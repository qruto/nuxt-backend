/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'

// The backend component with the provider component below it, its queue and
// workpools included: what one refused email does to the others of its batch,
// from `send` to the requests the provider gets.

/** An address no check here can tell is bad, and the provider refuses. */
const REFUSED = 'someone@refused.dev'

interface ProviderEmail { to: string | string[], bcc?: string | string[], subject?: string, reply_to?: string | string[], headers?: Record<string, string> }

let t: ReturnType<typeof convexTest>
/** Every email the provider took, with its request's path. */
let accepted: Array<{ path: string, email: ProviderEmail }>
let requests: Array<{ path: string, key: string | null }>

/** The provider: strict batches (one refused address refuses the request), and single sends. `answer` stands in for its next answers. */
function provider(answer?: (path: string, count: number) => Response | undefined) {
  let sent = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    requests.push({ path, key: new Headers(init?.headers).get('idempotency-key') })
    const instead = answer?.(path, requests.filter(request => request.path === path).length)
    if (instead) return instead
    const body = JSON.parse(String(init?.body)) as ProviderEmail | ProviderEmail[]
    const emails = Array.isArray(body) ? body : [body]
    if (emails.some(email => [email.to].flat().includes(REFUSED))) {
      return Response.json({ statusCode: 422, name: 'validation_error', message: 'Invalid `to` field.' }, { status: 422, statusText: 'Unprocessable Entity' })
    }
    const ids = emails.map((email) => {
      accepted.push({ path, email })
      return { id: `re_${++sent}` }
    })
    return Response.json(Array.isArray(body) ? { data: ids } : ids[0])
  }))
}

const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())
const send = async (to: string, extra: Record<string, unknown> = {}) => (await t.mutation(api.email.send, { to, subject: `To ${to}`, text: 'hi', ...extra }))!
const status = (emailId: string) => t.query(api.email.status, { emailId })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  accepted = []
  requests = []
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
  vi.stubEnv('EMAIL_API_KEY', 're_test_key')
  vi.stubEnv('EMAIL_FROM', 'Acme <hello@acme.dev>')
  vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('a batch the provider refuses for one of its emails', () => {
  test('still delivers the others, under the records they had', async () => {
    provider()
    const notice = await send('ada@acme.dev', { replyTo: ['team@acme.dev'], headers: [{ name: 'X-Kind', value: 'newDevice' }] })
    const refused = await send(REFUSED)
    const invite = await send('grace@acme.dev')
    await settle()

    expect(accepted.map(({ path, email }) => [path, email.to]).sort()).toEqual([['/emails', ['ada@acme.dev']], ['/emails', ['grace@acme.dev']]])
    expect(accepted.find(({ email }) => [email.to].flat()[0] === 'ada@acme.dev')?.email).toMatchObject({ subject: 'To ada@acme.dev', reply_to: ['team@acme.dev'], headers: { 'X-Kind': 'newDevice' } })
    expect(await status(notice)).toMatchObject({ status: 'sent', errorMessage: null })
    expect(await status(invite)).toMatchObject({ status: 'sent', errorMessage: null })
    // Refused on its own too: that is its answer, and it is asked no more.
    expect(await status(refused)).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('422') })
    expect(requests.filter(request => request.path === '/emails')).toHaveLength(3)
  })

  test('sends each of the others once, though the provider limits the first tries', async () => {
    provider((path, count) => path === '/emails' && count <= 3 ? Response.json({ statusCode: 429 }, { status: 429 }) : undefined)
    const notice = await send('ada@acme.dev')
    await send(REFUSED)
    await settle()

    expect(accepted.map(({ email }) => email.to)).toEqual([['ada@acme.dev']])
    expect(await status(notice)).toMatchObject({ status: 'sent' })
    // Every try of one email under one key of its own, never the batch's.
    const batch = requests.find(request => request.path === '/emails/batch')!.key
    const keys = new Set(requests.filter(request => request.path === '/emails').map(request => request.key))
    expect(keys.size).toBe(2)
    expect(keys).not.toContain(batch)
  })

  test('leaves a batch refused for its key alone: no email of it would go either', async () => {
    provider(() => Response.json({ statusCode: 401, name: 'validation_error', message: 'API key is invalid' }, { status: 401, statusText: 'Unauthorized' }))
    const notice = await send('ada@acme.dev')
    await settle()

    expect(requests.map(request => request.path)).toEqual(['/emails/batch'])
    expect(await status(notice)).toMatchObject({ status: 'failed' })
  })

  test('makes no request of its own for a batch that was sent', async () => {
    provider()
    await send('ada@acme.dev')
    await send('grace@acme.dev')
    await settle()

    expect(requests.map(request => request.path)).toEqual(['/emails/batch'])
  })
})

describe('an address the provider would refuse', () => {
  test.each(['no-at-sign', 'ada@acme', 'ada@bob@acme.dev', 'ada@example.com', 'ada@test.com', 'Ada <ada@acme..dev>'])('reaches no batch: %s', async (to) => {
    provider()
    expect(await t.mutation(api.email.send, { to, subject: 'Hello', text: 'hi' })).toBeNull()
    await settle()

    expect(requests).toEqual([])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('email.invalid_address'))
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining(to))
  })

  test('is left out, and the email goes to the others', async () => {
    provider()
    await t.mutation(api.email.send, { to: ['Ada <ada@acme.dev>', 'nobody'], cc: ['grace@acme.dev', 'x@example.com'], bcc: ['nope'], replyTo: ['a visitor'], subject: 'Hello', text: 'hi' })
    await settle()

    expect(accepted).toHaveLength(1)
    expect(accepted[0]!.email).toMatchObject({ to: ['Ada <ada@acme.dev>'], cc: ['grace@acme.dev'] })
    expect(accepted[0]!.email.reply_to ?? []).toEqual([])
    expect(accepted[0]!.email.bcc ?? []).toEqual([])
  })

  test('costs a contact message its Reply-To, not its delivery', async () => {
    provider()
    const { delivery } = await t.mutation(api.inbound.storeContact, { name: 'Mo', email: 'mo@@acme', message: 'A message long enough.', to: 'team@acme.dev' })
    await settle()

    expect(delivery).toBe('copy')
    expect(accepted.map(({ email }) => email.to)).toEqual([['team@acme.dev']])
    expect(accepted[0]!.email.reply_to ?? []).toEqual([])
  })
})
