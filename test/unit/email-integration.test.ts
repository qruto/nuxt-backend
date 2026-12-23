import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Resend } from 'resend'
import { setupEmail } from '#hub/email'
import type { EmailComponents } from '#hub/email'

// Mock the marketing Resend SDK. The factory's segment/contact/broadcast
// objects are stable across `new Resend()` calls, so `new Resend().segments.*`
// in a test is the very spy the helper invokes internally.
vi.mock('resend', () => {
  const segments = { create: vi.fn(), list: vi.fn(), remove: vi.fn() }
  const contacts = { create: vi.fn(), get: vi.fn(), list: vi.fn(), update: vi.fn(), remove: vi.fn(), segments: { add: vi.fn(), remove: vi.fn() } }
  const broadcasts = { create: vi.fn(), list: vi.fn(), send: vi.fn(), remove: vi.fn() }
  class Resend {
    segments = segments
    contacts = contacts
    broadcasts = broadcasts
  }
  return { Resend }
})

const refs = {
  send: 'ref:send',
  status: 'ref:status',
  get: 'ref:get',
  cancel: 'ref:cancel',
  cleanup: 'ref:cleanup',
  cleanupAbandoned: 'ref:cleanupAbandoned',
  handleWebhook: 'ref:handleWebhook',
}
// Every delivery goes through the webhook log, so the component carries it.
const webhooks = { record: 'ref:webhooks.record', settle: 'ref:webhooks.settle', listRecent: 'ref:webhooks.listRecent' }
const component = { backend: { email: refs, webhooks } } as unknown as EmailComponents

// The guarded webhook edge fails closed (503) without a configured secret.
beforeEach(() => {
  process.env.EMAIL_WEBHOOK_SECRET = 'whsec_test'
})
afterEach(() => {
  delete process.env.EMAIL_WEBHOOK_SECRET
})

function makeCtx() {
  return {
    runMutation: vi.fn(),
    runQuery: vi.fn(),
    runAction: vi.fn(),
  }
}

// The shared marketing SDK instance (same object every `new Resend()`).
type MarketingSdk = {
  segments: { create: ReturnType<typeof vi.fn>, list: ReturnType<typeof vi.fn>, remove: ReturnType<typeof vi.fn> }
  contacts: {
    create: ReturnType<typeof vi.fn>
    get: ReturnType<typeof vi.fn>
    list: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
    remove: ReturnType<typeof vi.fn>
    segments: { add: ReturnType<typeof vi.fn>, remove: ReturnType<typeof vi.fn> }
  }
  broadcasts: { create: ReturnType<typeof vi.fn>, list: ReturnType<typeof vi.fn>, send: ReturnType<typeof vi.fn>, remove: ReturnType<typeof vi.fn> }
}
const sdk = new (Resend as unknown as new () => MarketingSdk)()

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('setupEmail transactional helpers', () => {
  it('send forwards options to the component send mutation', async () => {
    const ctx = makeCtx()
    ctx.runMutation.mockResolvedValue('em_1')
    const email = setupEmail(component)
    const options = { to: 'a@b.com', subject: 'Hi', html: '<p>hi</p>' }

    expect(await email.send(ctx, options)).toBe('em_1')
    // With the app's retention, `{}` for the defaults.
    expect(ctx.runMutation).toHaveBeenCalledWith(refs.send, { ...options, retention: {} })
  })

  it('status queries the component for a delivery record', async () => {
    const ctx = makeCtx()
    ctx.runQuery.mockResolvedValue({ status: 'delivered' })
    const email = setupEmail(component)

    expect(await email.status(ctx, 'em_1')).toStrictEqual({ status: 'delivered' })
    expect(ctx.runQuery).toHaveBeenCalledWith(refs.status, { emailId: 'em_1' })
  })

  it('cancel runs the component cancel mutation', async () => {
    const ctx = makeCtx()
    ctx.runMutation.mockResolvedValue(null)
    const email = setupEmail(component)

    await email.cancel(ctx, 'em_1')
    expect(ctx.runMutation).toHaveBeenCalledWith(refs.cancel, { emailId: 'em_1' })
  })

  it('cleanup / cleanupAbandoned schedule the component pruning with the retention window', async () => {
    const email = setupEmail(component)
    const ctx = makeCtx()
    await email.cleanup(ctx, { olderThan: 1_000 })
    await email.cleanupAbandoned(ctx)
    expect(ctx.runMutation).toHaveBeenNthCalledWith(1, 'ref:cleanup', { olderThanMs: 1_000 })
    expect(ctx.runMutation).toHaveBeenNthCalledWith(2, 'ref:cleanupAbandoned', {})
  })

  it('webhookHandler forwards the body and the signature headers, and answers a verified delivery 200', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.delivered', deliveryId: 'msg_1', lease: 1 })
    const email = setupEmail(component)
    const request = new Request('https://app.test/resend-webhook', {
      method: 'POST',
      body: '{"type":"email.delivered"}',
      headers: { 'svix-id': 'msg_1', 'content-type': 'application/json' },
    })

    const res = await email.webhookHandler(ctx, request)

    expect(res).toBeInstanceOf(Response)
    expect(res.status).toBe(200)
    expect(ctx.runAction).toHaveBeenCalledWith(refs.handleWebhook, { body: '{"type":"email.delivered"}', headers: { 'svix-id': 'msg_1' } })
    expect(ctx.runMutation).toHaveBeenCalledWith(webhooks.settle, expect.objectContaining({ deliveryId: 'msg_1', lease: 1, outcome: 'ok' }))
  })

  // A 2xx without the signed id ran nothing the edge could settle: passed on, the provider would never retry the event.
  it('webhookHandler answers 500 to a component 2xx that names no delivery id', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.delivered' })
    const onDelivered = vi.fn()

    const res = await setupEmail(component, { onEvent: onDelivered }).webhookHandler(ctx, new Request('https://app.test/resend-webhook', {
      method: 'POST',
      body: '{"type":"email.delivered"}',
      headers: { 'svix-id': 'msg_1' },
    }))

    expect(res.status).toBe(500)
    expect(onDelivered).not.toHaveBeenCalled()
  })

  it('webhookHandler fails closed with 503 while the secret env is unset', async () => {
    delete process.env.EMAIL_WEBHOOK_SECRET
    const ctx = makeCtx()
    const email = setupEmail(component)

    const res = await email.webhookHandler(ctx, new Request('https://app.test/x', { method: 'POST', body: 'x' }))
    expect(res.status).toBe(503)
    expect(ctx.runAction).not.toHaveBeenCalled()
  })

  it('webhookHandler passes non-2xx component responses through (bad signature = 403)', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 403, body: 'Invalid signature' })
    const email = setupEmail(component)
    const request = new Request('https://app.test/resend-webhook', { method: 'POST', body: 'x' })

    const res = await email.webhookHandler(ctx, request)
    expect(res.status).toBe(403)
  })

  it('exposes the reactive getEmailStatus query', () => {
    const email = setupEmail(component)
    expect(email.api.getEmailStatus).toBeDefined()
  })

  describe('getSandboxInbox', () => {
    const invoke = (fn: unknown, ctx: unknown, args: unknown) =>
      (fn as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler(ctx, args)
    const messages = [{ from: 'onboarding@resend.dev', subject: 'Code', text: '123456', receivedAt: 1 }]
    const read = async () => {
      const ctx = { runAction: vi.fn(async () => messages) }
      const withInbox = setupEmail({ backend: { email: { ...refs, inbox: 'ref:inbox' } } } as unknown as EmailComponents)
      return { ctx, answer: await invoke(withInbox.api.getSandboxInbox, ctx, { address: 'delivered+a@resend.dev' }) }
    }
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('reads the dev inbox through the component\'s action once the deployment opts in outside production', async () => {
      vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
      vi.stubEnv('EMAIL_DEV_INBOX', '1')
      const { ctx, answer } = await read()
      expect(answer).toEqual(messages)
      expect(ctx.runAction).toHaveBeenCalledWith('ref:inbox', { address: 'delivered+a@resend.dev' })
    })

    /** A read through an app whose auth adapter answers `account` for the address asked about. */
    const readAs = async (account: Record<string, unknown> | null, address = ' Delivered+Root@resend.dev ', options: Parameters<typeof setupEmail>[1] = {}) => {
      const ctx = { runAction: vi.fn(async () => messages), runQuery: vi.fn(async () => account) }
      const withInbox = setupEmail({ backend: { email: { ...refs, inbox: 'ref:inbox' }, adapter: { findOne: 'ref:findOne' } } } as unknown as EmailComponents, options)
      return { ctx, answer: await invoke(withInbox.api.getSandboxInbox, ctx, { address }) }
    }

    it.each([
      ['an administrator', { _id: 'u1', role: 'admin' }, {}],
      ['an administrator among several roles', { _id: 'u1', role: 'user,admin' }, {}],
      ['an app role named an admin role', { _id: 'u1', role: 'support' }, { adminRoles: ['support'] }],
      ['an administrator named by id', { _id: 'u1', role: 'user' }, { adminUserIds: ['u1'] }],
      ['a passkey-only account', { _id: 'u1', role: 'user', passkeyOnly: true }, {}],
    ])('shows no mail for %s, never asking the provider', async (_label, account, options) => {
      vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
      vi.stubEnv('EMAIL_DEV_INBOX', '1')
      const { ctx, answer } = await readAs(account, undefined, options as never)
      expect(answer).toEqual([])
      expect(ctx.runAction).not.toHaveBeenCalled()
      // The account is found by the address as Better Auth stores it.
      expect(ctx.runQuery).toHaveBeenCalledWith('ref:findOne', { model: 'user', where: [{ field: 'email', value: 'delivered+root@resend.dev' }] })
    })

    it.each([
      ['a test account', { _id: 'u2', role: 'user', passkeyOnly: false }],
      ['an address with no account yet', null],
    ])('shows the mail of %s', async (_label, account) => {
      vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
      vi.stubEnv('EMAIL_DEV_INBOX', '1')
      const { answer } = await readAs(account)
      expect(answer).toEqual(messages)
    })

    it.each([
      ['without the opt-in', 'sandbox', undefined],
      ['with another value', 'development', 'true'],
      ['on production', 'production', '1'],
      ['on a deployment that does not say what it is', undefined, '1'],
    ])('answers nothing %s, never asking the provider', async (_label, environment, flag) => {
      vi.stubEnv('BACKEND_ENVIRONMENT', environment)
      vi.stubEnv('EMAIL_DEV_INBOX', flag)
      const { ctx, answer } = await read()
      expect(answer).toEqual([])
      expect(ctx.runAction).not.toHaveBeenCalled()
    })
  })
})

describe('setupEmail marketing helpers', () => {
  // The app's own shapes on both sides: what the provider answers beside them never reaches it.
  const createdAt = '2026-01-02T03:04:05.000Z'
  const at = Date.parse(createdAt)

  it('makes, lists and removes segments, every page of them', async () => {
    sdk.segments.create.mockResolvedValue({ data: { object: 'segment', id: 'seg_1', name: 'Newsletter' }, error: null })
    sdk.segments.list
      .mockResolvedValueOnce({ data: { object: 'list', data: [{ id: 'seg_1', name: 'Newsletter', created_at: createdAt }], has_more: true }, error: null })
      .mockResolvedValueOnce({ data: { object: 'list', data: [{ id: 'seg_2', name: 'Beta', created_at: createdAt }], has_more: false }, error: null })
    sdk.segments.remove.mockResolvedValue({ data: { id: 'seg_1', deleted: true }, error: null })
    const email = setupEmail(component)

    expect(await email.segments.create({ name: 'Newsletter' })).toStrictEqual({ id: 'seg_1' })
    expect(sdk.segments.create).toHaveBeenCalledWith({ name: 'Newsletter' })
    expect(await email.segments.list()).toStrictEqual([{ id: 'seg_1', name: 'Newsletter', createdAt: at }, { id: 'seg_2', name: 'Beta', createdAt: at }])
    expect(sdk.segments.list).toHaveBeenLastCalledWith({ limit: 100, after: 'seg_1' })
    expect(await email.segments.remove('seg_1')).toBeUndefined()
    expect(sdk.segments.remove).toHaveBeenCalledWith('seg_1')
  })

  it('puts an existing contact in a segment and takes it out, by its address', async () => {
    sdk.contacts.segments.add.mockResolvedValue({ data: { id: 'seg_1' }, error: null })
    sdk.contacts.segments.remove.mockResolvedValue({ data: { id: 'seg_1', deleted: true }, error: null })
    const email = setupEmail(component)

    await email.segments.addContact({ email: 'Ada@B.com', segmentId: 'seg_1' })
    expect(sdk.contacts.segments.add).toHaveBeenCalledWith({ email: 'ada@b.com', segmentId: 'seg_1' })
    await email.segments.removeContact({ email: 'ada@b.com', segmentId: 'seg_1' })
    expect(sdk.contacts.segments.remove).toHaveBeenCalledWith({ email: 'ada@b.com', segmentId: 'seg_1' })
  })

  it('keeps contacts by their address: made, read, paged, changed and removed', async () => {
    const row = { object: 'contact', id: 'c1', email: 'ada@b.com', first_name: 'Ada', last_name: null, unsubscribed: false, created_at: createdAt }
    const contact = { id: 'c1', email: 'ada@b.com', firstName: 'Ada', lastName: null, unsubscribed: false, createdAt: at }
    sdk.contacts.create.mockResolvedValue({ data: { object: 'contact', id: 'c1' }, error: null })
    sdk.contacts.get.mockResolvedValueOnce({ data: { ...row, properties: { strips: { type: 'number', value: 12 } } }, error: null }).mockResolvedValueOnce({ data: null, error: { name: 'not_found', message: 'Contact not found' } })
    sdk.contacts.list.mockResolvedValue({ data: { object: 'list', data: [row], has_more: true }, error: null })
    sdk.contacts.update.mockResolvedValue({ data: { id: 'c1' }, error: null })
    sdk.contacts.remove.mockResolvedValue({ data: null, error: { name: 'not_found', message: 'Contact not found' } })
    const email = setupEmail(component)

    expect(await email.contacts.create({ email: 'Ada@B.com', firstName: 'Ada', segmentIds: ['seg_1'] })).toStrictEqual({ id: 'c1' })
    expect(sdk.contacts.create).toHaveBeenCalledWith({ email: 'ada@b.com', firstName: 'Ada', segments: [{ id: 'seg_1' }] })
    expect(await email.contacts.get('ada@b.com')).toStrictEqual({ ...contact, properties: { strips: 12 } })
    expect(await email.contacts.get('gone@b.com')).toBeNull()
    expect(await email.contacts.list({ segmentId: 'seg_1', paginationOpts: { numItems: 500, cursor: 'c0' } })).toStrictEqual({ page: [contact], isDone: false, continueCursor: 'c1' })
    expect(sdk.contacts.list).toHaveBeenCalledWith({ segmentId: 'seg_1', limit: 100, after: 'c0' })
    await email.contacts.update({ email: 'ada@b.com', properties: { strips: 13 } })
    expect(sdk.contacts.update).toHaveBeenCalledWith({ email: 'ada@b.com', properties: { strips: 13 } })
    // One already gone is what removing asks for.
    expect(await email.contacts.remove('ada@b.com')).toBeUndefined()
  })

  it('makes, lists, sends and removes broadcasts, with times in epoch milliseconds', async () => {
    sdk.broadcasts.create.mockResolvedValue({ data: { id: 'b1' }, error: null })
    sdk.broadcasts.list.mockResolvedValue({ data: { object: 'list', data: [{ id: 'b1', name: 'May news', audience_id: 'seg_1', segment_id: 'seg_1', status: 'queued', created_at: createdAt, scheduled_at: createdAt, sent_at: null }], has_more: false }, error: null })
    sdk.broadcasts.send.mockResolvedValue({ data: { id: 'b1' }, error: null })
    sdk.broadcasts.remove.mockResolvedValue({ data: { object: 'broadcast', id: 'b1', deleted: true }, error: null })
    const email = setupEmail(component)

    expect(await email.broadcasts.create({ segmentId: 'seg_1', from: 'x@y.com', subject: 'Hi', html: '<p>Hi</p>' })).toStrictEqual({ id: 'b1' })
    expect(sdk.broadcasts.create).toHaveBeenCalledWith({ segmentId: 'seg_1', from: 'x@y.com', subject: 'Hi', html: '<p>Hi</p>' })
    expect(await email.broadcasts.list()).toStrictEqual([{ id: 'b1', name: 'May news', segmentId: 'seg_1', status: 'queued', createdAt: at, scheduledAt: at, sentAt: null }])
    await email.broadcasts.send('b1', { scheduledAt: at })
    expect(sdk.broadcasts.send).toHaveBeenCalledWith('b1', { scheduledAt: createdAt })
    await email.broadcasts.send('b1')
    expect(sdk.broadcasts.send).toHaveBeenLastCalledWith('b1', undefined)
    expect(await email.broadcasts.remove('b1')).toBeUndefined()
  })

  it('sends a broadcast from the marketing sender, else the transactional one, unless it names its own', async () => {
    sdk.broadcasts.create.mockResolvedValue({ data: { id: 'b1' }, error: null })
    const email = setupEmail(component)
    const sender = async (payload: { from?: string } = {}) => {
      sdk.broadcasts.create.mockClear()
      await email.broadcasts.create({ segmentId: 'seg_1', subject: 'Hi', html: '<p>Hi</p>', ...payload })
      return (sdk.broadcasts.create.mock.calls[0]![0] as { from: string }).from
    }
    vi.stubEnv('EMAIL_FROM', 'Acme <hello@mail.acme.com>')
    vi.stubEnv('EMAIL_MARKETING_FROM', 'Acme News <news@news.acme.com>')
    expect(await sender()).toBe('Acme News <news@news.acme.com>')
    expect(await sender({ from: 'ceo@acme.com' })).toBe('ceo@acme.com')
    vi.stubEnv('EMAIL_MARKETING_FROM', '')
    expect(await sender()).toBe('Acme <hello@mail.acme.com>')
    vi.stubEnv('EMAIL_FROM', '')
    expect(await sender()).toBe('onboarding@resend.dev')
    vi.unstubAllEnvs()
  })

  it('throws a namespaced error when the SDK returns an error', async () => {
    sdk.segments.create.mockResolvedValue({ data: null, error: { message: 'rate limited' } })
    const email = setupEmail(component)

    const refusal = email.segments.create({ name: 'x' })
    await expect(refusal).rejects.toThrow('[nuxt-backend] Resend: rate limited')
    // The provider's words stay in the message, for the log; the client reads the code.
    await expect(refusal).rejects.toMatchObject({ data: { code: 'unavailable', service: 'email', reason: 'provider_refused' } })
  })
})

describe('email event hooks', () => {
  function webhookRequest(payload: unknown) {
    return new Request('https://x.convex.site/resend-webhook', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  }

  it('runs the app\'s hook after the component verifies the event, under its signed id', async () => {
    const onBounced = vi.fn()
    const email = setupEmail(component, { onEvent: onBounced })
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.bounced', deliveryId: 'msg_1', lease: 1 })

    await email.webhookHandler(ctx as never, webhookRequest({
      type: 'email.bounced',
      data: { email_id: 'em_1', to: ['bounced@resend.dev'] },
    }))

    expect(onBounced).toHaveBeenCalledWith(ctx, expect.objectContaining({
      id: 'msg_1',
      type: 'email.bounced',
      data: expect.objectContaining({ email_id: 'em_1', to: ['bounced@resend.dev'] }),
    }))
  })

  it('tells the hook of contact events too', async () => {
    const onContact = vi.fn()
    const email = setupEmail(component, { onEvent: onContact })
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'contact.created', deliveryId: 'msg_1', lease: 1 })

    await email.webhookHandler(ctx as never, webhookRequest({
      type: 'contact.created',
      data: { id: 'c_1', email: 'a@b.co' },
    }))

    expect(onContact).toHaveBeenCalledWith(ctx, expect.objectContaining({ type: 'contact.created' }))
  })

  it('acknowledges a verified type it does not know with 202, and tells the hook', async () => {
    const onEvent = vi.fn()
    const email = setupEmail(component, { onEvent })
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.some_future_thing', deliveryId: 'msg_1', lease: 1 })

    const res = await email.webhookHandler(ctx as never, webhookRequest({ type: 'email.some_future_thing' }))

    expect(res.status).toBe(202)
    expect(onEvent).toHaveBeenCalledWith(ctx, expect.objectContaining({ id: 'msg_1', type: 'email.some_future_thing' }))
  })

  it('does not run handlers when the component rejects the event (bad signature)', async () => {
    const onDelivered = vi.fn()
    const email = setupEmail(component, { onEvent: onDelivered })
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 403, body: 'invalid signature' })

    await email.webhookHandler(ctx as never, webhookRequest({ type: 'email.delivered', data: {} }))

    expect(onDelivered).toHaveBeenCalledTimes(0)
  })

  it('tells the hook nothing of a malformed body', async () => {
    const onEvent = vi.fn()
    const email = setupEmail(component, { onEvent })
    const verified = (type?: string) => {
      const ctx = makeCtx()
      ctx.runAction.mockResolvedValue({ status: 202, body: '', ...(type === undefined ? {} : { type }), deliveryId: 'msg_1', lease: 1 })
      return ctx
    }

    // The hook runs for a delivery that reads, so the check below is not vacuous.
    expect((await email.webhookHandler(verified('email.complained') as never, webhookRequest({ type: 'email.complained', data: {} }))).status).toBe(200)
    expect(onEvent).toHaveBeenCalledOnce()

    const malformed = new Request('https://x.convex.site/resend-webhook', { method: 'POST', body: 'not json' })
    expect((await email.webhookHandler(verified() as never, malformed)).status).toBe(202)
    expect(onEvent).toHaveBeenCalledOnce()
  })
})
