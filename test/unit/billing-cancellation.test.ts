import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import type { BillingContext } from '../../src/convex/billing/context'
import { type CancellationKit, createCancellations } from '../../src/convex/billing/cancellation'

// The cancel page's rules that the commerce suites (each provider's API)
// don't reach: what a declaration must hold, whose plan an address names,
// a provider that keeps failing, and emails that can't be sent.

vi.mock('convex/server', async original => ({ ...await original<typeof import('convex/server')>(), createFunctionHandle: vi.fn(async () => 'handle') }))

const DAY = 24 * 60 * 60 * 1000
const END = Date.UTC(2027, 1, 1)

type Row = Record<string, unknown> & { id: string }
const state = { row: null as Row | null, members: [] as Array<{ organizationId: string, manages: boolean }>, subscriptions: {} as Record<string, object[]> }
const calls: Array<[string, Record<string, unknown>]> = []
const sent: Array<{ name: string, data: Record<string, unknown> }> = []
const events: object[] = []
const sendTemplate = vi.fn(async (_ctx: unknown, name: string, data: Record<string, unknown>): Promise<string | null> => {
  sent.push({ name, data })
  return 'msg_1'
})
const endWithPeriod = vi.fn<CancellationKit['subscriptions']['endWithPeriod']>()

const ctx = {
  runQuery: async (name: string, args: Record<string, unknown>) => {
    if (name === 'cancellations.get') return state.row
    if (name === 'findMany') return { page: state.members }
    return (args.where as Array<{ value: string }>)[0]!.value === 'ada@example.com' ? { _id: 'u1' } : null
  },
  runMutation: async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args])
    if (name === 'cancellations.settle') state.row = { ...state.row!, ...args, settledAt: 1 }
    return name === 'cancellations.receive' ? 1000 : null
  },
} as never

const plan = (id: string, fields: object = {}) => ({ id, productId: 'prod_pro', provider: 'polar', status: 'active', currentPeriodEnd: END, ...fields })

function make({ cancelPage = true, billTo = 'user' }: { cancelPage?: boolean | { notify?: string }, billTo?: 'user' | 'organization' } = {}) {
  const context = {
    components: { backend: {
      cancellations: Object.fromEntries(['receive', 'get', 'settle', 'leftToTeam'].map(name => [name, `cancellations.${name}`])),
      adapter: { findOne: 'findOne', findMany: 'findMany' },
    } },
    config: { lifecycle: { cancelPage }, email: { sendTemplate } },
    billTo,
    adapter: { name: 'polar' },
    reads: { subscriptions: async (_ctx: unknown, entityId: string) => state.subscriptions[entityId] ?? [] },
    managesBilling: async (_ctx: unknown, _userId: string, workspaceId: string) => state.members.find(member => member.organizationId === workspaceId)?.manages ?? null,
    recordEvent: async (_ctx: unknown, entityId: string, event: object) => void events.push({ entityId, ...event }),
  } as unknown as BillingContext
  return createCancellations(context, {
    subscriptions: { endWithPeriod },
    freePlan: { isFreeProduct: async (_ctx, productId) => productId === 'prod_free' },
    nameOf: async () => 'Pro',
    settingsPath: '/settings',
  })
}

const declaration = { kind: 'ordinary' as const, name: ' Ada ', email: ' Ada@Example.com ', contract: ' Pro plan ' }
const refused = (request: Promise<unknown>) => request.then(() => null, error => getBackendError(error))
/** Every step of the outbox over one kept cancellation, as its try number `attempts`. */
async function run(cancellations: ReturnType<typeof createCancellations>, fields: object = {}, attempts = 0) {
  state.row = { id: 'c1', kind: 'ordinary', name: 'Ada', email: 'ada@example.com', contract: 'Pro plan', receivedAt: 1000, ...fields }
  for (const step of [cancellations.steps.plan, cancellations.steps.confirmation, cancellations.steps.team, cancellations.steps.trail]) await step(ctx, { entityId: 'c1', attempts } as never)
  return state.row!
}

beforeEach(() => {
  Object.assign(state, { row: null, members: [], subscriptions: { u1: [plan('sub_1')] } })
  for (const list of [calls, sent, events]) list.length = 0
  sendTemplate.mockClear()
  endWithPeriod.mockReset().mockResolvedValue({ endsAt: END })
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {})
})

describe('a declaration', () => {
  it('is kept as it was sent, trimmed, its address in lower case', async () => {
    expect(await make().request(ctx, { ...declaration, reason: 'Not asked for', locale: ' de ' })).toEqual({ receivedAt: 1000 })
    expect(calls).toEqual([['cancellations.receive', { kind: 'ordinary', name: 'Ada', email: 'ada@example.com', contract: 'Pro plan', locale: 'de', provider: 'polar', runEffects: 'handle' }]])
  })

  it('is refused on the field that is missing, too long or no date', async () => {
    const { request } = make()
    expect(await refused(request(ctx, { ...declaration, email: 'ada' }))).toMatchObject({ code: 'invalid_input', data: { field: 'email' } })
    expect(await refused(request(ctx, { ...declaration, name: ' ' }))).toMatchObject({ code: 'invalid_input', data: { field: 'name' } })
    expect(await refused(request(ctx, { ...declaration, contract: 'x'.repeat(201) }))).toMatchObject({ code: 'invalid_input', data: { field: 'contract', reason: 'too_long' } })
    expect(await refused(request(ctx, { ...declaration, kind: 'cause' }))).toMatchObject({ code: 'invalid_input', data: { field: 'reason' } })
    for (const endsOn of ['tomorrow', '2027-02-30', '']) expect(await refused(request(ctx, { ...declaration, endsOn })), endsOn).toMatchObject({ code: 'invalid_input', data: { field: 'endsOn' } })
    expect(calls).toEqual([])
  })

  it('is refused while the page is off', async () => {
    expect(await refused(make({ cancelPage: false }).request(ctx, declaration))).toMatchObject({ code: 'unavailable', data: { reason: 'not_configured' } })
  })
})

describe('the plan a cancellation means', () => {
  it('is the one paid plan the account pays for, a free one and an ended one aside', async () => {
    state.subscriptions = { u1: [plan('sub_free', { productId: 'prod_free' }), plan('sub_old', { status: 'canceled' }), plan('sub_1')] }
    expect(await run(make())).toMatchObject({ entityId: 'u1', subscriptionId: 'sub_1', scheduled: true, endsAt: END })
    expect(events).toEqual([{ entityId: 'u1', type: 'billing.cancellation_received', actor: null, targetId: 'sub_1', data: { productId: 'prod_pro' } }])
  })

  it('is a workspace\'s for the people who manage its billing, never for a plain member', async () => {
    state.members = [{ organizationId: 'org_1', manages: false }]
    state.subscriptions = { org_1: [plan('sub_1')], org_2: [plan('sub_2')] }
    const cancellations = make({ billTo: 'organization' })
    expect(await run(cancellations)).toMatchObject({ left: 'no_plan' })
    expect(endWithPeriod).not.toHaveBeenCalled()
    state.members = [{ organizationId: 'org_1', manages: false }, { organizationId: 'org_2', manages: true }]
    expect(await run(cancellations)).toMatchObject({ entityId: 'org_2', subscriptionId: 'sub_2', scheduled: true })
  })

  it('is the team\'s to find among several', async () => {
    state.subscriptions = { u1: [plan('sub_1'), plan('sub_2')] }
    expect(await run(make({ cancelPage: { notify: 'team@acme.com' } }))).toMatchObject({ userId: 'u1', left: 'several_plans' })
    expect(endWithPeriod).not.toHaveBeenCalled()
    expect(calls.map(([name]) => name)).toContain('cancellations.leftToTeam')
    expect(sent.map(({ name, data }) => [name, data.email])).toEqual([['cancellationReceipt', 'ada@example.com'], ['cancellationLeft', 'team@acme.com']])
    expect(events).toEqual([])
  })

  it('is the team\'s to end at a provider the app no longer sells through', async () => {
    state.subscriptions = { u1: [plan('sub_1', { provider: 'stripe' })] }
    expect(await run(make())).toMatchObject({ subscriptionId: 'sub_1', left: 'refused' })
    expect(endWithPeriod).not.toHaveBeenCalled()
  })

  it('ends with its period for an end inside it, and is left to the team for one past it', async () => {
    expect(await run(make(), { endsOn: new Date(END - 3 * DAY).toISOString().slice(0, 10) })).toMatchObject({ scheduled: true })
    expect(await run(make(), { endsOn: new Date(END + 3 * DAY).toISOString().slice(0, 10) })).toMatchObject({ left: 'later_end' })
  })

  it('has ended already where the provider says so', async () => {
    endWithPeriod.mockResolvedValue(null)
    expect(await run(make())).toMatchObject({ scheduled: true, endsAt: expect.any(Number) })
  })
})

describe('a provider that fails', () => {
  it('is asked again on the next run, then left to the team, with the confirmation sent', async () => {
    endWithPeriod.mockRejectedValue(new Error('down'))
    await expect(run(make(), {}, 0)).rejects.toThrow('down')
    expect(sent).toEqual([])
    expect(await run(make(), {}, 3)).toMatchObject({ subscriptionId: 'sub_1', left: 'refused' })
    expect(sent).toMatchObject([{ name: 'cancellationReceipt', data: { plan: null } }])
    expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain('billing.cancellation_left')
  })
})

describe('the emails', () => {
  it('are sent in the page\'s language to someone whose own is unknown, and once per cancellation', async () => {
    await run(make(), { locale: 'de' })
    expect(sendTemplate.mock.calls[0]?.slice(1)).toMatchObject(['cancellationReceipt', {}, { fallbackLocale: 'de', idempotencyKey: 'nuxt-backend:cancellation:c1' }])
  })

  it('are logged when they have nowhere to go', async () => {
    sendTemplate.mockResolvedValue(null)
    state.subscriptions = {}
    await run(make({ cancelPage: { notify: 'team@acme.com' } }))
    const said = vi.mocked(console.error).mock.calls.map(call => String(call[0]))
    expect(said.some(line => line.includes('billing.cancellation_receipt_failed'))).toBe(true)
    expect(said.some(line => line.includes('billing.cancellation_left'))).toBe(true)
    sendTemplate.mockImplementation(async (_ctx, name, data) => {
      sent.push({ name, data })
      return 'msg_1'
    })
  })
})

it('does nothing for a cancellation an erasure took', async () => {
  const { steps } = make()
  for (const step of Object.values(steps)) await step(ctx, { entityId: 'c1', attempts: 0 } as never)
  expect([calls, sent, events]).toEqual([[], [], []])
})
