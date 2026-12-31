/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { setupEmail } from '#hub/email'
import type { EmailSyncReport } from '../../src/convex/email/sync'

// `email sync` and the senders' domains: a domain the account lacks is
// added, in the region `EMAIL_REGION` names, and the provider is asked to
// look for its records. Until it is verified the report carries what
// verifies it: the Domain Connect links of its DNS host, or the records to
// add by hand at a host that takes none. A dry run adds nothing and asks
// for no check, and a refusal leaves the rest of the sync standing.

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const email = setupEmail(components as never, { brand: { name: 'Panels', address: 'Panels Ltd, 1 Example Street, Dublin' } })

const sync = actionGeneric({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<EmailSyncReport> => ctx.runAction(makeFunctionReference<'action'>('email:syncEmail') as never, { dryRun, webhook: 'off' } as never),
})

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './email.js': () => Promise.resolve({ ...email.api }),
  './test.js': () => Promise.resolve({ sync }),
})
const syncRef = makeFunctionReference<'action', { dryRun?: boolean }, EmailSyncReport>('test:sync')

const DOMAIN = 'mail.panels.example'
const LINK = 'https://dash.cloudflare.example/domainconnect/v2/apply?domain=panels.example'
const RECORDS = [
  { record: 'DKIM', name: 'resend._domainkey.mail', type: 'TXT', ttl: 'Auto', status: 'not_started', value: 'p=MIGfMA0' },
  { record: 'SPF', name: 'send.mail', type: 'MX', ttl: 'Auto', status: 'not_started', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10 },
  { record: 'SPF', name: 'send.mail', type: 'TXT', ttl: 'Auto', status: 'verified', value: 'v=spf1 include:amazonses.com ~all' },
]
const MISSING = [
  { type: 'TXT', name: 'resend._domainkey.mail', value: 'p=MIGfMA0' },
  { type: 'MX', name: 'send.mail', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10 },
]

/** A stand-in for the email provider's domains: the account's own, whether a DNS host takes a link, and the calls it refuses. */
const provider = {
  domains: [] as Array<{ id: string, name: string, status: string, region: string }>,
  connect: { object: 'connect_link', supported: false } as Record<string, unknown>,
  refused: new Set<string>(),
  changes: [] as Array<{ call: string, body: unknown }>,
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

/** What the provider answers one call about its domains. */
function domainAnswer(call: string, body: Record<string, unknown> | undefined): Response {
  if (call === 'GET /domains') return json({ object: 'list', has_more: false, data: provider.domains })
  if (call === 'POST /domains') return json({ object: 'domain', id: 'domain_new', status: 'not_started', region: 'us-east-1', ...body, records: RECORDS })
  if (call.endsWith('/connect-link')) return json(provider.connect)
  return json({ object: 'domain', ...provider.domains[0], records: RECORDS })
}

function stubProvider() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.host === 'cloudflare-dns.com') return json({ Status: 3 })
    const method = init?.method ?? 'GET'
    const call = `${method} ${url.pathname}`
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    if (url.pathname.startsWith('/domains')) {
      if (method !== 'GET') provider.changes.push({ call, body })
      return provider.refused.has(call) ? json({ name: 'validation_error', message: 'Your plan includes 1 domain.', statusCode: 403 }, 403) : domainAnswer(call, body)
    }
    // The accounts' segment is there already, and nothing else is declared.
    return json({ object: 'list', has_more: false, data: url.pathname === '/segments' ? [{ id: 'segment_accounts', name: 'Accounts' }] : [] })
  }))
}

const held = (status: string, name = DOMAIN) => ({ id: 'domain_held', name, status, region: 'eu-west-1' })
const domainEntries = (report: EmailSyncReport) => report.log.filter(entry => entry.kind === 'domain')

let t: ReturnType<typeof testApp>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 31, 12) })
  vi.spyOn(console, 'info').mockImplementation(() => {})
  // The provider's SDK logs each refusal it answers.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('SITE_URL', 'https://panels.example.com')
  vi.stubEnv('EMAIL_API_KEY', 're_test_key')
  vi.stubEnv('EMAIL_FROM', `Panels <hello@${DOMAIN}>`)
  provider.domains = []
  provider.connect = { object: 'connect_link', supported: false }
  provider.refused.clear()
  provider.changes = []
  stubProvider()
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('a sender\'s domain the account lacks', () => {
  test('is added in the region EMAIL_REGION names, and comes back with the link its DNS host takes the records through', async () => {
    vi.stubEnv('EMAIL_REGION', 'eu-west-1')
    provider.connect = { object: 'connect_link', supported: true, dns_provider: 'Cloudflare', links: [{ purpose: 'mail', url: LINK }] }
    const report = await t.action(syncRef, {})
    expect(domainEntries(report)).toEqual([{ action: 'created', kind: 'domain', key: DOMAIN, id: 'domain_new' }])
    expect(report.senders).toEqual([{ variable: 'EMAIL_FROM', domain: DOMAIN, region: 'eu-west-1', dmarc: null, status: 'pending', dns: { host: 'Cloudflare', links: [LINK] } }])
    expect(report.region).toEqual({ expected: 'eu-west-1', actual: 'eu-west-1' })
    // Added, then the provider starts to look for its records.
    expect(provider.changes).toEqual([
      { call: 'POST /domains', body: expect.objectContaining({ name: DOMAIN, region: 'eu-west-1' }) },
      { call: 'POST /domains/domain_new/verify', body: undefined },
    ])
  })

  test('comes back with the records still missing when its DNS host takes no link', async () => {
    const report = await t.action(syncRef, {})
    expect(report.senders[0]).toMatchObject({ region: 'us-east-1', dns: { records: MISSING } })
  })

  test('is not added on a dry run, which says it would be', async () => {
    const report = await t.action(syncRef, { dryRun: true })
    expect(domainEntries(report)).toEqual([{ action: 'would-create', kind: 'domain', key: DOMAIN }])
    expect(report.senders).toEqual([{ variable: 'EMAIL_FROM', domain: DOMAIN, region: null, dmarc: null, status: 'absent' }])
    expect(provider.changes).toEqual([])
  })

  test('sends from its parent\'s region when EMAIL_REGION is unset: a verified parent does not verify it', async () => {
    provider.domains = [held('verified', 'panels.example')]
    await t.action(syncRef, {})
    expect(provider.changes[0]).toEqual({ call: 'POST /domains', body: expect.objectContaining({ name: DOMAIN, region: 'eu-west-1' }) })
  })

  test('leaves the rest of the sync standing when the provider refuses it, and says why', async () => {
    provider.refused.add('POST /domains')
    const report = await t.action(syncRef, {})
    expect(domainEntries(report)).toEqual([{ action: 'drift', kind: 'domain', key: DOMAIN, note: 'not added: Your plan includes 1 domain.' }])
    expect(report).toMatchObject({ key: 'full', senders: [{ status: 'absent' }] })
  })

  test('is added once for two senders that share it', async () => {
    vi.stubEnv('EMAIL_MARKETING_FROM', `news@${DOMAIN}`)
    const report = await t.action(syncRef, {})
    expect(provider.changes.filter(change => change.call === 'POST /domains')).toHaveLength(1)
    expect(report.senders.map(sender => [sender.variable, sender.status])).toEqual([['EMAIL_FROM', 'pending'], ['EMAIL_MARKETING_FROM', 'pending']])
  })

  test('is never the provider\'s own test domain, nor one of an account whose domains cannot be read', async () => {
    vi.stubEnv('EMAIL_FROM', 'onboarding@resend.dev')
    expect((await t.action(syncRef, {})).senders).toEqual([{ variable: 'EMAIL_FROM', domain: 'resend.dev', region: null, dmarc: null }])
    vi.stubEnv('EMAIL_FROM', `hello@${DOMAIN}`)
    provider.refused.add('GET /domains')
    expect((await t.action(syncRef, {})).senders).toEqual([{ variable: 'EMAIL_FROM', domain: DOMAIN, region: null, dmarc: null }])
    expect(provider.changes).toEqual([])
  })
})

describe('a sender\'s domain the account has', () => {
  test('is left alone once verified', async () => {
    provider.domains = [held('verified')]
    const report = await t.action(syncRef, {})
    expect(domainEntries(report)).toEqual([{ action: 'exists', kind: 'domain', key: DOMAIN, id: 'domain_held' }])
    expect(report.senders).toEqual([{ variable: 'EMAIL_FROM', domain: DOMAIN, region: 'eu-west-1', dmarc: null, status: 'verified' }])
    expect(provider.changes).toEqual([])
  })

  test.each([
    { status: 'not_started', after: 'pending', checks: 1 },
    { status: 'failed', after: 'pending', checks: 1 },
    { status: 'pending', after: 'pending', checks: 0 },
    // It sends: another check would mark it pending.
    { status: 'partially_verified', after: 'partially_verified', checks: 0 },
  ])('that is $status reads $after, with the records it lacks, after $checks new checks', async ({ status, after, checks }) => {
    provider.domains = [held(status)]
    const report = await t.action(syncRef, {})
    expect(report.senders[0]).toMatchObject({ status: after, dns: { records: MISSING } })
    expect(provider.changes.map(change => change.call)).toEqual(Array.from({ length: checks }, () => 'POST /domains/domain_held/verify'))
  })

  test('is read and not checked again on a dry run, and keeps its status when the check is refused', async () => {
    provider.domains = [held('failed')]
    expect((await t.action(syncRef, { dryRun: true })).senders[0]).toMatchObject({ status: 'failed', dns: { records: MISSING } })
    expect(provider.changes).toEqual([])
    provider.refused.add('POST /domains/domain_held/verify')
    expect((await t.action(syncRef, {})).senders[0]).toMatchObject({ status: 'failed' })
  })

  test('has no DNS part when neither the link nor the records can be read', async () => {
    provider.domains = [held('pending')]
    provider.refused.add('GET /domains/domain_held')
    provider.refused.add('GET /domains/domain_held/connect-link')
    expect((await t.action(syncRef, {})).senders).toEqual([{ variable: 'EMAIL_FROM', domain: DOMAIN, region: 'eu-west-1', dmarc: null, status: 'pending' }])
  })
})
