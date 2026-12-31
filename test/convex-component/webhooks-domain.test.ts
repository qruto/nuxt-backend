/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { backendTest } from 'nuxt-backend/test'
import { Webhook } from 'standardwebhooks'
import { getBackendError } from '#hub/errors'
import { type BackendWebhooks, setupWebhooks, type WebhooksOptions } from '../../src/convex/webhooks/index'

// `backend.webhooks`, as an app's own functions call it: across the
// component's boundary, with the app's events and their data checked. How a
// delivery goes from there is outgoing-webhooks.test.ts.

const components = componentsGeneric() as never
const webhooks = setupWebhooks(components, {
  events: {
    'strip.finished': { label: 'A comic strip is ready', data: v.object({ id: v.string(), panels: v.number() }) },
    'strip.deleted': 'A comic strip was deleted',
  },
})

/** Calls one function of `backend.webhooks` from a mutation, or from a query, as an app's own function does. */
const call = { args: { name: v.string(), args: v.any() }, handler: (ctx: never, { name, args }: { name: string, args: unknown }) => (webhooks[name as 'send'] as (ctx: never, args: unknown) => Promise<unknown>)(ctx, args) }
const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './app.js': () => Promise.resolve({ write: mutationGeneric(call as never), read: queryGeneric(call as never) }),
})
type Call = { name: keyof BackendWebhooks, args: Record<string, unknown> }
const writeRef = makeFunctionReference<'mutation', Call, never>('app:write')
const readRef = makeFunctionReference<'query', Call, never>('app:read')

let t: ReturnType<typeof testApp>
let received: Array<{ url: string, headers: Record<string, string>, body: string }>

const write = (name: Call['name'], args: Record<string, unknown>): Promise<never> => t.mutation(writeRef, { name, args })
const read = (name: Call['name'], args: Record<string, unknown>): Promise<never> => t.query(readRef, { name, args })
const refusal = async (promise: Promise<unknown>) => promise.then(() => null, error => getBackendError(error) ?? error)
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(250)
    await t.finishInProgressScheduledFunctions()
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.UTC(2026, 11, 31, 12) })
  received = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '8.8.8.8' }] : [] })
    received.push({ url: String(input), headers: init!.headers as Record<string, string>, body: String(init!.body) })
    return new Response(null, { status: 200 })
  }))
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('backend.webhooks', () => {
  test('a workspace adds an address, gets the event it asked for, and reads how it went', async () => {
    const { endpoint, secret } = await write('addEndpoint', { workspaceId: 'w1', url: 'https://acme.com/in', events: ['strip.finished'], description: 'Our site' }) as { endpoint: { id: string }, secret: string }
    const { eventId, deliveries } = await write('send', { workspaceId: 'w1', type: 'strip.finished', data: { id: 's1', panels: 4 }, key: 's1' }) as { eventId: string, deliveries: number }
    expect(deliveries).toBe(1)
    expect(await write('send', { workspaceId: 'w1', type: 'strip.deleted', data: { id: 's1' } })).toEqual({ eventId: null, deliveries: 0 })
    await settle()

    expect(received).toHaveLength(1)
    expect(new Webhook(secret).verify(received[0]!.body, received[0]!.headers)).toEqual({ type: 'strip.finished', timestamp: '2026-12-31T12:00:00.000Z', data: { id: 's1', panels: 4 } })
    expect(received[0]!.headers['webhook-id']).toBe(eventId)

    const { page } = await read('listDeliveries', { workspaceId: 'w1', endpointId: endpoint.id, status: 'delivered', paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ id: string }> }
    expect(page).toMatchObject([{ eventId, type: 'strip.finished', status: 'delivered' }])
    expect(await read('getDelivery', { workspaceId: 'w1', deliveryId: page[0]!.id })).toMatchObject({ body: received[0]!.body })

    await write('replay', { workspaceId: 'w1', deliveryId: page[0]!.id })
    await write('sendTest', { workspaceId: 'w1', endpointId: endpoint.id })
    await settle()
    expect(received.map(({ body }) => (JSON.parse(body) as { type: string }).type).sort()).toEqual(['strip.finished', 'strip.finished', 'webhook.test'])
  })

  test('an address changes, gets a new secret, and goes', async () => {
    const { endpoint } = await write('addEndpoint', { workspaceId: 'w1', url: 'https://acme.com/in' }) as { endpoint: { id: string } }
    const at = { workspaceId: 'w1', endpointId: endpoint.id }
    expect(await write('updateEndpoint', { ...at, events: ['strip.deleted'], description: 'Cleanup', paused: true })).toMatchObject({ events: ['strip.deleted'], description: 'Cleanup', off: 'paused' })
    expect(await write('updateEndpoint', { ...at, paused: false })).not.toHaveProperty('off')
    expect(await write('rotateSecret', at)).toEqual({ secret: expect.stringMatching(/^whsec_/) })
    await write('replayFailed', { ...at, since: 0 })
    expect(await read('listEndpoints', { workspaceId: 'w1' })).toHaveLength(1)
    await write('removeEndpoint', at)
    expect(await read('listEndpoints', { workspaceId: 'w1' })).toEqual([])
  })

  test('an event the app does not name is a mistake in its code, and a person choosing one is told', async () => {
    await expect(write('send', { workspaceId: 'w1', type: 'strip.lost', data: {} })).rejects.toThrow(/`strip\.lost` is no event of this app/)
    expect(await refusal(write('addEndpoint', { workspaceId: 'w1', url: 'https://acme.com/in', events: ['strip.lost'] }))).toMatchObject({ code: 'invalid_input', data: { field: 'events', reason: 'unknown' } })
    expect(await refusal(write('updateEndpoint', { workspaceId: 'w1', endpointId: 'x', events: ['webhook.test'] }))).toMatchObject({ code: 'invalid_input', data: { field: 'events' } })
  })

  test('data of another shape than the event names is refused, and nothing is sent', async () => {
    await write('addEndpoint', { workspaceId: 'w1', url: 'https://acme.com/in' })
    await expect(write('send', { workspaceId: 'w1', type: 'strip.finished', data: { id: 's1' } })).rejects.toThrow(/panels/)
    await expect(write('send', { workspaceId: 'w1', type: 'strip.finished', data: { id: 's1', panels: 4, email: 'ada@example.com' } })).rejects.toThrow(/email/)
    await settle()
    expect(received).toEqual([])
  })

  test('lists the events a person chooses from', () => {
    expect(webhooks.events).toEqual([{ type: 'strip.finished', label: 'A comic strip is ready' }, { type: 'strip.deleted', label: 'A comic strip was deleted' }])
  })
})

describe('defineBackend({ webhooks })', () => {
  test.each<[unknown, RegExp]>([
    [{}, /names no event/],
    [{ events: {} }, /names no event/],
    [{ events: { 'strip finished': 'A strip is ready' } }, /strip finished.*joined by dots/],
    [{ events: { 'webhook.test': 'Mine' } }, /test event the package sends itself/],
    [{ events: { ['a'.repeat(129)]: 'Long' } }, /longer than 128/],
    [{ events: { 'strip.finished': ' ' } }, /needs a label/],
    [{ events: { 'strip.finished': { data: v.any() } } }, /needs a label/],
  ])('refuses %j', (options, message) => {
    expect(() => setupWebhooks(components, options as WebhooksOptions)).toThrow(message)
  })
})
