/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anyApi, defineSchema, makeFunctionReference, mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { Webhook } from 'standardwebhooks'
import { getBackendError } from '#hub/errors'
import * as packaged from 'nuxt-backend/api'
import { resetBackend } from '../../src/convex/core/registry'
import { defineBackend } from 'nuxt-backend/server'

// The Webhooks section of the settings page: what its packaged functions let
// a workspace's people do, what they leave on the activity trail, and who
// hears of it. How a delivery travels is outgoing-webhooks.test.ts, and who
// each function refuses is authorization-probes.test.ts.

const URL_OF = 'https://hooks.acme.com/in'

let t: ReturnType<typeof app>
let ada: Member
let received: Array<{ url: string, headers: Record<string, string>, body: string }>
/** What the customer's server answers. */
let answer: number

function app() {
  resetBackend()
  const backend = defineBackend({ brand: { name: 'Panels' }, permissions: { 'strips:read': 'Read strips' }, webhooks: { events: { 'strip.finished': 'A strip is ready', 'strip.deleted': 'A strip is deleted' } } })
  return backendTest(defineSchema({}), {
    './_generated/api.js': () => Promise.resolve({}),
    './backend.js': () => Promise.resolve({ ...packaged }),
    './strips.js': () => Promise.resolve({
      finish: mutationGeneric({ args: { workspaceId: v.string() }, handler: (ctx, { workspaceId }) => backend.webhooks.send(ctx, { workspaceId, type: 'strip.finished', data: { id: 's1' } }) }),
    }),
  })()
}

type Member = Awaited<ReturnType<typeof asUser>>
const api = anyApi.backend as any

const refusal = async (call: Promise<unknown>) => {
  const error = await call.then(() => undefined, (thrown: unknown) => thrown)
  const read = getBackendError(error)
  return read ? { ...read.data, code: read.code } : { thrown: String(error) }
}
const newWebhook = (more: Record<string, unknown> = {}, by = ada): Promise<{ id: string, secret: string }> => by.mutation(api.addWebhookEndpoint, { url: URL_OF, description: 'Accounting', ...more })
const endpoints = async (by = ada) => (await by.query(api.listWebhookEndpoints, {})).endpoints
const logOf = async (endpointId: string, by = ada) => (await by.query(api.listWebhookDeliveries, { endpointId, paginationOpts: { numItems: 10, cursor: null } })).page
const trail = async () => (await ada.query(api.listWorkspaceActivity, { paginationOpts: { numItems: 50, cursor: null } })).page
const inbox = async (by: Member) => (await by.query(api.listNotifications, { paginationOpts: { numItems: 50, cursor: null } })).page
const finish = () => t.mutation(makeFunctionReference<'mutation'>('strips:finish'), { workspaceId: ada.workspaceId })
const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) {
    vi.advanceTimersByTime(250)
    await t.finishInProgressScheduledFunctions()
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.UTC(2026, 11, 31, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  received = []
  answer = 200
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '8.8.8.8' }] : [] })
    received.push({ url: String(input), headers: init!.headers as Record<string, string>, body: String(init!.body) })
    return new Response(null, { status: answer })
  }))
  t = app()
  ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a workspace\'s webhooks', () => {
  test('are added, tried out and read back, the secret only once', async () => {
    const { id, secret } = await newWebhook({ events: ['strip.finished'] })
    expect(await ada.query(api.listWebhookEndpoints, {})).toEqual({
      endpoints: [{ id, url: URL_OF, events: ['strip.finished'], description: 'Accounting', createdAt: expect.any(Number) }],
      events: [{ type: 'strip.finished', label: 'A strip is ready' }, { type: 'strip.deleted', label: 'A strip is deleted' }],
      max: 20,
    })
    const { deliveryId } = await ada.mutation(api.testWebhookEndpoint, { id })
    await finish()
    await settle()
    expect(received.map(({ headers, body }) => (new Webhook(secret).verify(body, headers) as { type: string }).type).sort()).toEqual(['strip.finished', 'webhook.test'])
    const log = await logOf(id)
    expect(log).toHaveLength(2)
    expect(log).toMatchObject([{ status: 'delivered' }, { id: deliveryId, type: 'webhook.test', status: 'delivered' }])
    expect(await ada.query(api.getWebhookDelivery, { id: deliveryId })).toMatchObject({ body: expect.stringContaining('"webhook.test"') })
  })

  test('are managed by owners and admins, and by a role that holds the permission', async () => {
    const { id } = await newWebhook()
    const member = await asUser(t, { email: 'grace@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
    expect(await member.query(api.listWebhookEndpoints, {})).toBeNull()
    expect(await member.query(api.listWebhookDeliveries, { endpointId: id, paginationOpts: { numItems: 5, cursor: null } })).toBeNull()
    expect(await refusal(newWebhook({}, member))).toMatchObject({ code: 'forbidden', reason: 'permission' })
    const admin = await asUser(t, { email: 'linus@example.com', workspace: ada.workspaceId!, workspaceRole: 'admin' })
    expect(await endpoints(admin)).toHaveLength(1)
    const { id: role } = await ada.mutation(api.createWorkspaceRole, { name: 'Integrator', permissions: ['webhooks:manage'] })
    const integrator = await asUser(t, { email: 'margaret@example.com', workspace: ada.workspaceId!, workspaceRole: role })
    await integrator.mutation(api.setWebhookPaused, { id, paused: true })
    expect(await endpoints(integrator)).toMatchObject([{ id, off: 'paused' }])
  })

  test('of another workspace stay as they are', async () => {
    const { id } = await newWebhook()
    const other = await asUser(t, { email: 'grace@example.com', workspace: await seedWorkspace(t, { name: 'Labs' }), workspaceRole: 'owner' })
    expect(await other.mutation(api.removeWebhookEndpoint, { id })).toBeNull()
    expect(await refusal(other.mutation(api.updateWebhookEndpoint, { id, url: 'https://evil.example.org/in' }))).toMatchObject({ code: 'invalid_input', field: 'endpointId' })
    expect(await logOf(id, other)).toEqual([])
    expect(await endpoints()).toMatchObject([{ id, url: URL_OF }])
  })

  test('change, and an address saved as it was is no move', async () => {
    const { id } = await newWebhook()
    await ada.mutation(api.updateWebhookEndpoint, { id, url: URL_OF, events: ['strip.deleted'], description: null })
    expect(await endpoints()).toEqual([expect.objectContaining({ id, events: ['strip.deleted'] })])
    expect((await endpoints())[0]).not.toHaveProperty('description')
    await ada.mutation(api.updateWebhookEndpoint, { id, url: 'https://new.acme.com/in' })
    expect((await trail()).slice(0, 2)).toMatchObject([{ type: 'webhook.moved', data: { label: 'new.acme.com' } }, { type: 'webhook.updated', data: { label: 'hooks.acme.com' } }])
  })

  test('refuse an address nothing may be sent to, by the field and the reason a form shows', async () => {
    expect(await refusal(newWebhook({ url: 'http://hooks.acme.com/in' }))).toMatchObject({ code: 'invalid_input', field: 'url', reason: 'not_https' })
    expect(await refusal(newWebhook({ url: 'https://10.0.0.8/in' }))).toMatchObject({ field: 'url', reason: 'private_host' })
    expect(await refusal(newWebhook({ events: ['strip.lost'] }))).toMatchObject({ field: 'events' })
    expect(await endpoints()).toEqual([])
  })

  test('get a new secret, the old one signing beside it for as long as chosen', async () => {
    const { id, secret: old } = await newWebhook()
    const signs = (secret: string) => {
      const { body, headers } = received.at(-1)!
      try {
        return Boolean(new Webhook(secret).verify(body, headers))
      }
      catch {
        return false
      }
    }
    const { secret: next } = await ada.mutation(api.replaceWebhookSecret, { id, overlap: 'week' })
    vi.setSystemTime(Date.now() + 6 * 86_400_000)
    ada = await asUser(t, { email: 'linus@example.com', workspace: ada.workspaceId!, workspaceRole: 'owner' })
    await finish()
    await settle()
    expect([signs(old), signs(next)]).toEqual([true, true])
    const { secret: last } = await ada.mutation(api.replaceWebhookSecret, { id, overlap: 'none' })
    await finish()
    await settle()
    expect([signs(next), signs(last)]).toEqual([false, true])
  })

  test('send what failed again: one, or all of it', async () => {
    const { id } = await newWebhook()
    answer = 500
    await finish()
    await settle()
    await ada.mutation(api.setWebhookPaused, { id, paused: true })
    await settle()
    const [failed] = await logOf(id)
    expect(failed).toMatchObject({ status: 'failed' })
    expect(await refusal(ada.mutation(api.replayWebhookDelivery, { id: failed.id }))).toMatchObject({ code: 'not_ready', reason: 'webhook_off' })
    answer = 200
    await ada.mutation(api.setWebhookPaused, { id, paused: false })
    await ada.mutation(api.replayWebhookFailures, { endpointId: id })
    await settle()
    expect(await logOf(id)).toMatchObject([{ id: failed.id, status: 'delivered' }])
    const before = received.length
    await ada.mutation(api.replayWebhookDelivery, { id: failed.id })
    await settle()
    expect(received).toHaveLength(before + 1)
  })
})

describe('what a workspace hears of its webhooks', () => {
  test('every change is on its trail by name, never by address or secret', async () => {
    const { id, secret } = await newWebhook({ url: 'https://hooks.acme.com/in/t0p-s3cret', description: undefined })
    await ada.mutation(api.replaceWebhookSecret, { id, overlap: 'none' })
    await ada.mutation(api.setWebhookPaused, { id, paused: true })
    await ada.mutation(api.setWebhookPaused, { id, paused: false })
    await ada.mutation(api.removeWebhookEndpoint, { id })
    // Removed already: as gone as asked, and nothing more to tell.
    await ada.mutation(api.removeWebhookEndpoint, { id })
    const events = (await trail()).filter((event: { type: string }) => event.type.startsWith('webhook.'))
    expect(events.map((event: { type: string }) => event.type)).toEqual(['webhook.removed', 'webhook.resumed', 'webhook.paused', 'webhook.secret_replaced', 'webhook.added'])
    for (const event of events) expect(event).toMatchObject({ targetId: id, data: { label: 'hooks.acme.com' } })
    expect(JSON.stringify(events)).not.toMatch(/t0p-s3cret/)
    expect(JSON.stringify(events)).not.toContain(secret)
  })

  test('whoever manages them is told of a new address and of one that leads elsewhere, and a member is not', async () => {
    const admin = await asUser(t, { email: 'linus@example.com', workspace: ada.workspaceId!, workspaceRole: 'admin' })
    const member = await asUser(t, { email: 'grace@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
    const { id } = await newWebhook()
    await ada.mutation(api.updateWebhookEndpoint, { id, events: ['strip.deleted'] })
    await ada.mutation(api.updateWebhookEndpoint, { id, url: 'https://elsewhere.example.org/in' })
    for (const who of [ada, admin]) expect(await inbox(who)).toMatchObject([{ type: 'webhook.moved', data: { label: 'Accounting' } }, { type: 'webhook.added', data: { label: 'Accounting' } }])
    expect(await inbox(member)).toEqual([])
  })

  test('one that goes off by itself is told of, once and as nobody\'s act', async () => {
    const { id } = await newWebhook()
    answer = 410
    await finish()
    await settle()
    expect(await endpoints()).toMatchObject([{ id, off: 'gone' }])
    expect((await trail())[0]).toMatchObject({ type: 'webhook.off', actor: { kind: 'app' }, targetId: id, data: { label: 'Accounting', reason: 'gone' } })
    const told = (await inbox(ada)).filter((notification: { type: string }) => notification.type === 'webhook.off')
    expect(told).toHaveLength(1)
    await finish()
    await settle()
    expect((await inbox(ada)).filter((notification: { type: string }) => notification.type === 'webhook.off')).toHaveLength(1)
    expect(received).toHaveLength(1)
  })
})

describe('an app without the option', () => {
  test('has the functions and says so when one is called', async () => {
    resetBackend()
    defineBackend({ brand: { name: 'Panels' } })
    expect(await refusal(newWebhook())).toMatchObject({ code: 'unavailable', reason: 'unconfigured' })
  })
})
