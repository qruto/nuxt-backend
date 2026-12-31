import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupWebhookLog, type SetupWebhookLogOptions } from '../../src/convex/auth/admin/webhooks'
import { RECENT_SIGN_IN_TTL } from '#hub/constants'

// The log's own module, setupWebhookLog. `listAdminWebhooks` serves the
// deployment-wide delivery log — every account's provider delivery ids,
// event types, outcomes and handler errors —
// so it answers an administrator now, in person, the role read fresh from
// the user table, never from the token. Anyone else is refused in words
// (`unauthenticated`, `forbidden`), which the console and DevTools read
// from the query's error. `replayWebhook` is an
// administrator's write: in person, recently signed in, and only for a
// delivery the log holds.

const listRecent = 'ref:webhooks.listRecent'
const entry = 'ref:webhooks.entry'
const markReplayed = 'ref:webhooks.markReplayed'
const findOne = 'ref:findOne'

const components = {
  backend: {
    adapter: { findOne },
    webhooks: { record: 'ref:webhooks.record', settle: 'ref:webhooks.settle', listRecent, entry, markReplayed },
  },
}

const log = [{ service: 'billing', deliveryId: 'wh_1', type: 'order.paid', outcome: 'ok', receivedAt: 1 }]

/** The log as an administrator reads it here, where no BACKEND_ENVIRONMENT is set: nothing replays. */
const served = log.map(row => ({ ...row, canReplay: false }))

const member = { subject: 'u1', email: 'member@example.com', sessionId: 's1' }
const admin = { ...member, role: 'admin' }
/** Signed in a minute ago: recent enough for a write. */
const fresh = () => ({ ...admin, sessionId: 's1', authTime: Date.now() - 60_000 })

/** What the auth tables answer: the caller's live session, and the account as `stored`. */
const authTables = (args: unknown, stored: unknown) => (args as { model: string }).model === 'session' ? { userId: 'u1' } : stored

/** The account as the user table holds it now: by default, as its token says. */
type Stored = { role?: string, banned?: boolean } | null

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> }

function read(claims: Record<string, unknown> | null, options: SetupWebhookLogOptions = {}, args: { limit?: number } = {}, stored: Stored = claims as Stored) {
  const webhooks = setupWebhookLog(components, options)
  const ctx = {
    auth: { getUserIdentity: vi.fn(async () => claims) },
    runQuery: vi.fn(async (ref: unknown, args?: unknown) => ref === listRecent ? log : ref === findOne ? authTables(args, stored) : null),
  }
  return { ctx, result: (webhooks.api.listAdminWebhooks as unknown as Handler)._handler(ctx, args) }
}

describe('listAdminWebhooks — admin-only', () => {
  it('refuses a signed-out caller, without reading the log', async () => {
    const { ctx, result } = read(null)

    await expect(result).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    expect(ctx.runQuery).not.toHaveBeenCalled()
  })

  it.each([
    ['no role', member, {}],
    ['the plain user role', { ...member, role: 'user' }, { role: 'user' }],
    ['a role that only contains the word', { ...member, role: 'administrator' }, { role: 'administrator' }],
    // A token minted before the demotion or the ban still says admin until it expires.
    ['the admin role in a token, on an account demoted since', admin, { role: 'user' }],
    ['the admin role on a banned account', admin, { role: 'admin', banned: true }],
    ['the admin role in a token, on an account deleted since', admin, null, { code: 'unauthenticated' }],
  ])('refuses a signed-in member with %s', async (_, claims, stored, refused: object = { code: 'forbidden', reason: 'admin_only' }) => {
    const { ctx, result } = read(claims, {}, {}, stored)

    await expect(result).rejects.toMatchObject({ data: refused })
    expect(ctx.runQuery).toHaveBeenCalledWith(findOne, { model: 'user', where: [{ field: '_id', value: 'u1' }] })
    expect(ctx.runQuery).not.toHaveBeenCalledWith(listRecent, expect.anything())
  })

  it('serves an admin the log, passing the limit through', async () => {
    const { ctx, result } = read(admin, {}, { limit: 15 })

    await expect(result).resolves.toEqual(served)
    expect(ctx.runQuery).toHaveBeenCalledWith(listRecent, { limit: 15 })
  })

  it('reads a comma-separated role, as the admin plugin stores it', async () => {
    await expect(read(member, {}, {}, { role: 'user, admin' }).result).resolves.toEqual(served)
  })

  it('serves an admin promoted since their token was minted, and one named by id', async () => {
    await expect(read(member, {}, {}, { role: 'admin' }).result).resolves.toEqual(served)
    await expect(read(member, { adminUserIds: ['u1'] }, {}, {}).result).resolves.toEqual(served)
  })

  it('refuses an admin acting as someone else', async () => {
    await expect(read({ ...admin, impersonatedBy: 'admin-2' }).result).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'impersonating' } })
  })
})

describe('listAdminWebhooks — which rows can be replayed', () => {
  const paid = { service: 'billing', deliveryId: 'wh_1', type: 'order.paid', outcome: 'ok', receivedAt: 3 }
  const sent = { service: 'email', deliveryId: 'msg_1', type: 'email.sent', outcome: 'ok', receivedAt: 2 }
  const tally = { service: 'email', deliveryId: 'msg_x', outcome: 'invalid_signature', receivedAt: 1, count: 4 }
  // Read by the package when a buyer came back: no provider sent it, so none can send it again.
  const read = { service: 'billing', deliveryId: 'return:key_1', type: 'checkout.returned', outcome: 'ok', receivedAt: 0 }
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['development', undefined, [true, true, false]],
    ['production', ' Polar ', [true, true, false]],
    ['development', 'stripe', [false, true, false]],
    ['development', 'dodo', [false, true, false]],
    ['production', 'creem', [false, true, false]],
    // A typo sells through no provider, and the log still answers.
    ['development', 'pollar', [false, true, false]],
    ['preview', 'polar', [false, false, false]],
  ])('on %s, selling through %s: %j', async (environment, provider, expected) => {
    vi.stubEnv('BACKEND_ENVIRONMENT', environment)
    vi.stubEnv('BILLING_PROVIDER', provider)
    const webhooks = setupWebhookLog(components)
    const ctx = {
      auth: { getUserIdentity: vi.fn(async () => admin) },
      runQuery: vi.fn(async (ref: unknown, args?: unknown) => ref === listRecent ? [paid, sent, tally, read] : ref === findOne ? authTables(args, admin) : null),
    }
    const rows = await (webhooks.api.listAdminWebhooks as unknown as Handler)._handler(ctx, {}) as Array<{ canReplay: boolean }>
    expect(rows.map(row => row.canReplay)).toEqual([...expected, false])
  })
})

describe('replayWebhook', () => {
  // A replay runs on a production or development deployment alone.
  beforeEach(() => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  function replay(claims: Record<string, unknown> | null, args: { service: 'billing' | 'email', deliveryId: string }, held: Record<string, unknown> | null = { type: 'order.paid', outcome: 'handler_error', receivedAt: 1 }, options: { emailPath?: string } = {}) {
    const recordBackendEvent = vi.fn(async () => {})
    const webhooks = setupWebhookLog(components, { ...options, audit: { recordBackendEvent } as never })
    const ctx = {
      auth: { getUserIdentity: vi.fn(async () => claims) },
      runQuery: vi.fn(async (ref: unknown, args?: unknown) => ref === findOne ? authTables(args, { role: claims?.role }) : ref === entry ? held : null),
      runMutation: vi.fn(async (ref: unknown) => ref === markReplayed ? 42 : null),
    }
    return { ctx, recordBackendEvent, result: (webhooks.api.replayWebhook as unknown as Handler)._handler(ctx, args) }
  }

  it.each([
    ['nobody signed in', null, 'unauthenticated'],
    ['a member', { ...member, authTime: Date.now() }, 'forbidden'],
    ['an admin acting as someone', { ...fresh(), impersonatedBy: 'admin-2' }, 'forbidden'],
    ['an admin signed in long ago', { ...admin, authTime: Date.now() - (RECENT_SIGN_IN_TTL + 60_000) }, 'reauthentication_required'],
  ])('refuses %s before any provider call', async (_, claims, code) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { result } = replay(claims, { service: 'billing', deliveryId: 'wh_1' })
    await expect(result).rejects.toMatchObject({ data: { code } })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a delivery the log does not hold, on its id', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { result } = replay(fresh(), { service: 'email', deliveryId: 'msg_unknown' }, null)
    await expect(result).rejects.toMatchObject({ data: { code: 'invalid_input', field: 'deliveryId' } })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks the billing provider to redeliver the event, then stamps and records the replay', async () => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_test_token')
    const fetch = vi.fn(async () => new Response('null', { status: 202, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    const { ctx, recordBackendEvent, result } = replay(fresh(), { service: 'billing', deliveryId: 'wh_1' })

    await expect(result).resolves.toEqual({ replayedAt: 42 })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(String(url)).toMatch(/\/v1\/webhooks\/events\/wh_1\/redeliver$/)
    expect(String(url)).toMatch(/^https:\/\/sandbox-api\.polar\.sh\//)
    expect(ctx.runMutation).toHaveBeenCalledWith(markReplayed, { service: 'billing', deliveryId: 'wh_1' })
    expect(recordBackendEvent).toHaveBeenCalledWith(ctx, { type: 'webhook.replayed', data: { service: 'billing', delivery: 'wh_1', type: 'order.paid' } })
  })

  it.each(['stripe', 'dodo', 'creem'])('refuses a billing replay on %s, which has no API for it, and calls nobody', async (provider) => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', 'token')
    vi.stubEnv('BILLING_PROVIDER', provider)
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { ctx, result } = replay(fresh(), { service: 'billing', deliveryId: 'wh_1' })
    await expect(result).rejects.toMatchObject({ data: { code: 'unavailable', service: 'billing', reason: 'provider_unsupported' } })
    expect(fetch).not.toHaveBeenCalled()
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('asks the email provider to replay the event on this deployment\'s webhook', async () => {
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
    vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site')
    const urls: string[] = []
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      urls.push(url)
      const body = /\/webhooks(?:\?|$)/.test(url)
        ? { object: 'list', has_more: false, data: [
            { id: 'wh_other', endpoint: 'https://other-deployment.convex.site/email/events', events: [], status: 'enabled', created_at: '' },
            { id: 'wh_ours', endpoint: 'https://happy-otter-123.convex.site/email/events', events: [], status: 'enabled', created_at: '' },
          ] }
        : { object: 'webhook_event', id: 'msg_1' }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetch)
    const { result } = replay(fresh(), { service: 'email', deliveryId: 'msg_1' }, { type: 'email.delivered', outcome: 'ok', receivedAt: 1 })

    await expect(result).resolves.toEqual({ replayedAt: 42 })
    expect(urls.at(-1)).toBe('https://api.resend.com/webhooks/wh_ours/events/msg_1/replay')
  })

  /** Resend with `pages` of webhook endpoints, each id its endpoint; answers the paths asked for. */
  function resendWith(...pages: string[][]): string[] {
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
    vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site')
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      urls.push(url.pathname)
      const after = url.searchParams.get('after')
      const page = after === null ? 0 : pages.findIndex(endpoints => endpoints.at(-1) === after) + 1
      const body = url.pathname === '/webhooks'
        ? { object: 'list', has_more: page < pages.length - 1, data: pages[page]!.map(endpoint => ({ id: endpoint, endpoint, events: [], status: 'enabled', created_at: '' })) }
        : { object: 'webhook_event', id: 'msg_1' }
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    return urls
  }

  it('finds the webhook at the path the app moved its email route to, on any page of the list', async () => {
    const own = 'https://happy-otter-123.convex.site/hooks/email'
    const urls = resendWith(['https://other.convex.site/email/events'], [own])
    const { result } = replay(fresh(), { service: 'email', deliveryId: 'msg_1' }, undefined, { emailPath: '/hooks/email' })
    await expect(result).resolves.toEqual({ replayedAt: 42 })
    expect(decodeURIComponent(urls.at(-1)!)).toBe(`/webhooks/${own}/events/msg_1/replay`)
  })

  it('never asks another deployment\'s webhook, even the only one of the team', async () => {
    const urls = resendWith(['https://other.convex.site/email/events'])
    const { ctx, result } = replay(fresh(), { service: 'email', deliveryId: 'msg_1' })
    await expect(result).rejects.toMatchObject({ data: { code: 'unavailable', service: 'email', reason: 'provider_refused' } })
    expect(urls).toEqual(['/webhooks'])
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('reports a provider refusal as unavailable, stamping nothing', async () => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_test_token')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'ResourceNotFound', detail: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } })))
    const { ctx, result } = replay(fresh(), { service: 'billing', deliveryId: 'wh_1' })

    await expect(result).rejects.toMatchObject({ data: { code: 'unavailable', service: 'billing', reason: 'provider_refused' } })
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('says what is missing without the provider\'s key', async () => {
    vi.stubEnv('EMAIL_API_KEY', '')
    const { result } = replay(fresh(), { service: 'email', deliveryId: 'msg_1' })
    await expect(result).rejects.toMatchObject({ data: { code: 'unavailable', service: 'email', reason: 'not_configured' } })
  })
})
