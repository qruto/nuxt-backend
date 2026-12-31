/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { setupEmail } from '#hub/email'
import { lifecycleSettings } from '../../src/convex/email/lifecycle/index'
import type { EmailSyncReport } from '../../src/convex/email/sync'

// `email sync` against an account the provider pages: every listing the sync
// reads (topics, segments, contact properties, automations, domains) comes 20
// to an answer unless asked for more, so the sync reads each page by page and
// finds what it made before wherever it sits, makes nothing twice, and treats
// a refusal part of the way as the listing's own. Then what it decides about
// each declared object it finds: a topic's words brought up to date, a default
// the provider cannot change reported as drift, a topic followed by the id it
// kept after a rename, a property of another type, and the flows' templates
// and automations made once and kept as the deployment found them.

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const TOPICS = {
  tips: { name: 'Tips', description: 'How to get more out of Panels.', subscribedByDefault: true },
  offers: { name: 'Offers', description: 'Discounts and plan news.', subscribedByDefault: false },
}
const brand = { name: 'Panels', address: 'Panels Ltd, 1 Example Street, Dublin' }
const email = setupEmail(components as never, { brand, topics: TOPICS, contactProperties: { plan: 'string', strips: { type: 'number', fallback: 0 } } })
const withFlows = setupEmail(components as never, { brand, topics: TOPICS, lifecycle: { welcome: true } })

const sync = actionGeneric({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { dryRun }): Promise<EmailSyncReport> => ctx.runAction(makeFunctionReference<'action'>('email:syncEmail') as never, { dryRun, webhook: 'off' } as never),
})

const appWith = (api: object) => backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './email.js': () => Promise.resolve({ ...api }),
  './test.js': () => Promise.resolve({ sync }),
})
const plainApp = appWith(email.api)
const flowsApp = appWith(withFlows.api)
type App = ReturnType<typeof plainApp>

const syncRef = makeFunctionReference<'action', { dryRun?: boolean }, EmailSyncReport>('test:sync')
type KeptId = { kind: 'topic' | 'segment', key: string, providerId: string, version?: string }
const saveIds = (t: App, ids: KeptId[]) => t.mutation(components.backend.preferences.saveProviderIds as unknown as FunctionReference<'mutation'>, { ids })
const keptIds = (t: App) => t.query(components.backend.preferences.providerIds as unknown as FunctionReference<'query'>, {}) as Promise<KeptId[]>
const flowSettings = (t: App) => t.query(components.backend.lifecycle.settings as unknown as FunctionReference<'query'>, {}) as Promise<{ syncedAt: number, flows: Array<{ flow: string }>, caps: unknown } | null>
const configureFlows = (t: App, settings: { flows: unknown[], caps: unknown }) => t.mutation(components.backend.lifecycle.configure as unknown as FunctionReference<'mutation'>, settings)

type Item = Record<string, unknown> & { id: string }
interface Call { method: string, path: string, limit: string | null, after: string | null, body: Record<string, unknown> | undefined }
type Answer = { status: number, body: unknown, headers?: Record<string, string> }

/**
 * A stand-in for the email provider, paging every listing as it does (20 by
 * default, `limit` up to 100, from `after`): `listed` holds what the account
 * has by path, and what the sync makes joins it, so a second sync finds it.
 * `answers` answer a call before anything else; `refuse` adds one.
 */
const provider = {
  listed: {} as Record<string, Item[]>,
  /** The templates by alias; `true` once published. */
  templates: new Map<string, boolean>(),
  answers: [] as Array<(call: Call) => Answer | undefined>,
  calls: [] as Call[],
  /** When each call reached the provider, by the test's clock. */
  at: [] as number[],
  /** The headers every answer carries: the provider's rate limit, when a test sets one. */
  headers: {} as Record<string, string>,
}

function refuse(match: (call: Call) => boolean, status = 422, name = 'validation_error', message = 'refused') {
  provider.answers.push(call => match(call) ? { status, body: { name, message, statusCode: status } } : undefined)
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...provider.headers, ...headers } })

function stubProvider() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    // The DMARC lookups: no record anywhere.
    if (url.host === 'cloudflare-dns.com') return json({ Status: 3 })
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    const call: Call = { method, path: url.pathname, limit: url.searchParams.get('limit'), after: url.searchParams.get('after'), body }
    provider.calls.push(call)
    provider.at.push(Date.now())
    const answered = provider.answers.map(answer => answer(call)).find(Boolean)
    if (answered) return json(answered.body, answered.status, answered.headers)
    if (method === 'GET' && url.pathname.startsWith('/templates/')) {
      const alias = decodeURIComponent(url.pathname.slice('/templates/'.length))
      return provider.templates.has(alias) ? json({ object: 'template', id: `tpl_${alias}`, status: provider.templates.get(alias) ? 'published' : 'draft' }) : json({ name: 'not_found', message: 'Template not found', statusCode: 404 }, 404)
    }
    if (method === 'GET') {
      const items = provider.listed[url.pathname] ?? []
      const from = call.after ? items.findIndex(item => item.id === call.after) + 1 : 0
      const page = items.slice(from, from + Math.min(Number(call.limit) || 20, 100))
      return json({ object: 'list', has_more: from + page.length < items.length, data: page })
    }
    if (method === 'POST' && url.pathname === '/templates') {
      provider.templates.set(String(body!.alias), false)
      return json({ object: 'template', id: `tpl_${body!.alias as string}` })
    }
    const published = /^\/templates\/tpl_(.+)\/publish$/.exec(url.pathname)?.[1]
    if (published) provider.templates.set(published, true)
    const id = `made_${provider.calls.length}`
    if (method === 'POST' && ['/topics', '/segments', '/contact-properties', '/automations'].includes(url.pathname)) {
      (provider.listed[url.pathname] ??= []).push({ id, ...body })
    }
    return json({ object: 'x', id })
  }))
}

/** `count` items a listing holds beside the ones a test is about. */
const others = (prefix: string, count: number, fields: (index: number) => Record<string, unknown> = index => ({ name: `Other ${index}` })): Item[] =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}_${index}`, ...fields(index) }))

const asProvider = (topic: { name: string, description: string, subscribedByDefault: boolean }) => ({ name: topic.name, description: topic.description, default_subscription: topic.subscribedByDefault ? 'opt_in' : 'opt_out' })
const syncedTopics = () => [{ id: 'topic_tips', ...asProvider(TOPICS.tips) }, { id: 'topic_offers', ...asProvider(TOPICS.offers) }]

const made = (path: string) => provider.calls.filter(call => call.method === 'POST' && call.path === path)
const reads = (path: string) => provider.calls.filter(call => call.method === 'GET' && call.path === path)
const entries = (report: EmailSyncReport, kind: string) => report.log.filter(entry => entry.kind === kind).map(entry => `${entry.key}:${entry.action}`)

let t: App

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 9, 27, 12) })
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The provider's SDK logs each refusal it answers.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('SITE_URL', 'https://panels.example.com')
  vi.stubEnv('EMAIL_API_KEY', 're_test_key')
  provider.listed = { '/topics': syncedTopics() }
  provider.templates = new Map()
  provider.answers = []
  provider.calls = []
  provider.at = []
  provider.headers = {}
  stubProvider()
  t = plainApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('email sync on an account with more than a page of each listing', () => {
  test('finds the accounts\' segment on a later page by its name, keeps its id, and makes none', async () => {
    provider.listed['/segments'] = [...others('segment', 150), { id: 'segment_accounts', name: 'Accounts' }]
    // A dry run finds it too, and keeps nothing.
    expect(entries(await t.action(syncRef, { dryRun: true }), 'segment')).toEqual(['accounts:exists'])
    expect(await keptIds(t)).toEqual([])

    const report = await t.action(syncRef, {})
    expect(report.log).toContainEqual({ action: 'exists', kind: 'segment', key: 'accounts', id: 'segment_accounts' })
    expect(made('/segments')).toEqual([])
    expect(await keptIds(t)).toContainEqual({ kind: 'segment', key: 'accounts', providerId: 'segment_accounts' })
    // A hundred to a page, the second from the first page's last.
    expect(reads('/segments').slice(-2).map(call => [call.limit, call.after])).toEqual([['100', null], ['100', 'segment_99']])
  })

  test('says on a dry run which ids it would store for what it found, though it finds everything there', async () => {
    provider.listed['/segments'] = [{ id: 'segment_accounts', name: 'Accounts' }]
    const dry = await t.action(syncRef, { dryRun: true })
    expect([...entries(dry, 'topic'), ...entries(dry, 'segment')]).toEqual(['tips:exists', 'offers:exists', 'accounts:exists'])
    expect(dry.ids).toEqual([{ kind: 'topic', key: 'tips' }, { kind: 'topic', key: 'offers' }, { kind: 'segment', key: 'accounts' }])
    expect(await keptIds(t)).toEqual([])
    // Stored by the sync itself, after which a dry run has none to store.
    expect((await t.action(syncRef, {})).ids).toHaveLength(3)
    expect((await t.action(syncRef, { dryRun: true })).ids).toEqual([])
  })

  test('follows the segment by the id it kept, past the first page, over another one named Accounts', async () => {
    await saveIds(t, [{ kind: 'segment', key: 'accounts', providerId: 'segment_kept' }])
    provider.listed['/segments'] = [{ id: 'segment_named', name: 'Accounts' }, ...others('segment', 120), { id: 'segment_kept', name: 'Everyone with an account' }]
    const report = await t.action(syncRef, {})
    expect(report.log).toContainEqual({ action: 'exists', kind: 'segment', key: 'accounts', id: 'segment_kept' })
    expect(await keptIds(t)).toContainEqual({ kind: 'segment', key: 'accounts', providerId: 'segment_kept' })
  })

  test('finds a declared contact property on a later page, never makes it again, and reports one whose type drifted', async () => {
    provider.listed['/contact-properties'] = [
      ...others('property', 130, index => ({ key: `other_${index}`, type: 'string' })),
      { id: 'property_plan', key: 'plan', type: 'string' },
      { id: 'property_strips', key: 'strips', type: 'string' },
    ]
    const report = await t.action(syncRef, {})
    expect(report.log.filter(entry => entry.kind === 'property')).toEqual([
      { action: 'exists', kind: 'property', key: 'plan', id: 'property_plan' },
      { action: 'drift', kind: 'property', key: 'strips', id: 'property_strips', note: 'is a string at the provider' },
    ])
    expect(made('/contact-properties')).toEqual([])
  })

  test('reads the sending region of the sender\'s domain on a later page, against EMAIL_REGION', async () => {
    vi.stubEnv('EMAIL_FROM', 'Panels <hello@mail.panels.example>')
    vi.stubEnv('EMAIL_REGION', 'eu-west-1')
    provider.listed['/domains'] = [...others('domain', 105, index => ({ name: `other-${index}.example`, region: 'us-east-1' })), { id: 'domain_panels', name: 'mail.panels.example', region: 'eu-west-1', status: 'verified' }]
    const report = await t.action(syncRef, {})
    expect(report.senders).toEqual([{ variable: 'EMAIL_FROM', domain: 'mail.panels.example', region: 'eu-west-1', dmarc: null, status: 'verified' }])
    expect(report.region).toEqual({ expected: 'eu-west-1', actual: 'eu-west-1' })
  })

  test('stops at an empty page, whatever has_more says', async () => {
    provider.answers.push(call => call.method === 'GET' && call.path === '/segments' ? { status: 200, body: { object: 'list', has_more: true, data: [] } } : undefined)
    const report = await t.action(syncRef, {})
    expect(reads('/segments')).toHaveLength(1)
    expect(entries(report, 'segment')).toEqual(['accounts:created'])
  })

  test('stops after 50 reads of a provider that answers the same page forever', async () => {
    provider.answers.push(call => call.method === 'GET' && call.path === '/segments'
      ? { status: 200, body: { object: 'list', has_more: true, data: [{ id: 'segment_accounts', name: 'Accounts' }] } }
      : undefined)
    const report = await t.action(syncRef, {})
    expect(reads('/segments')).toHaveLength(50)
    expect(entries(report, 'segment')).toEqual(['accounts:exists'])
  })

  test('reads a listing up to its 50th page of 100: what lies past them reads as missing', async () => {
    provider.listed['/topics'] = [{ id: 'topic_offers', ...asProvider(TOPICS.offers) }, ...others('topic', 5000), { id: 'topic_tips', ...asProvider(TOPICS.tips) }]
    const report = await t.action(syncRef, { dryRun: true })
    expect(reads('/topics')).toHaveLength(50)
    expect(entries(report, 'topic')).toEqual(['tips:would-create', 'offers:exists'])
  })

  test('takes a refusal on a later page for the listing\'s own, and makes nothing it did not find', async () => {
    provider.listed['/segments'] = [...others('segment', 150), { id: 'segment_accounts', name: 'Accounts' }]
    refuse(call => call.path === '/segments' && call.after !== null, 500, 'application_error', 'try later')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to list the segments: try later/)
    expect(made('/segments')).toEqual([])
    expect(await keptIds(t)).toEqual([])
  })

  test('reports no region when the domains cannot be read to the end, and still finishes', async () => {
    vi.stubEnv('EMAIL_FROM', 'Panels <hello@panels.example>')
    provider.listed['/domains'] = [{ id: 'domain_panels', name: 'panels.example', region: 'eu-west-1' }, ...others('domain', 150, index => ({ name: `other-${index}.example`, region: 'us-east-1' }))]
    refuse(call => call.path === '/domains' && call.after !== null, 500, 'application_error')
    const report = await t.action(syncRef, {})
    expect(report).toMatchObject({ key: 'full', senders: [{ variable: 'EMAIL_FROM', domain: 'panels.example', region: null }], region: { actual: null } })
  })
})

describe('email sync and the declared topics', () => {
  test('brings a topic\'s words up to date at the provider, and says it would on a dry run', async () => {
    provider.listed['/topics'] = [{ id: 'topic_tips', ...asProvider({ ...TOPICS.tips, description: 'Tips, now and then.' }) }, { id: 'topic_offers', ...asProvider(TOPICS.offers) }]
    expect(entries(await t.action(syncRef, { dryRun: true }), 'topic')).toEqual(['tips:would-update', 'offers:exists'])
    expect(provider.calls.filter(call => call.method === 'PATCH')).toEqual([])

    const report = await t.action(syncRef, {})
    expect(entries(report, 'topic')).toEqual(['tips:updated', 'offers:exists'])
    expect(provider.calls.filter(call => call.method === 'PATCH').map(call => [call.path, call.body])).toEqual([
      ['/topics/topic_tips', expect.objectContaining({ name: 'Tips', description: TOPICS.tips.description })],
    ])
  })

  test('fails the sync when the provider refuses a topic\'s new words, or to make a topic', async () => {
    provider.listed['/topics'] = [{ id: 'topic_tips', ...asProvider({ ...TOPICS.tips, description: 'Tips, now and then.' }) }]
    refuse(call => call.method === 'PATCH' && call.path === '/topics/topic_tips')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to update the tips topic/)
    provider.listed['/topics'] = []
    refuse(call => call.method === 'POST' && call.path === '/topics')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to create the tips topic/)
    // Nothing the failed syncs found or made was kept.
    expect(await keptIds(t)).toEqual([])
  })

  test('reports a topic whose default differs as drift, and changes nothing there', async () => {
    provider.listed['/topics'] = [{ id: 'topic_tips', ...asProvider({ ...TOPICS.tips, description: 'Other words', subscribedByDefault: false }) }, { id: 'topic_offers', ...asProvider(TOPICS.offers) }]
    const report = await t.action(syncRef, {})
    expect(report.log).toContainEqual({ action: 'drift', kind: 'topic', key: 'tips', id: 'topic_tips', note: expect.stringMatching(/subscribes by opt_out at the provider.*a new key and a new name/) })
    expect(provider.calls.filter(call => call.method === 'PATCH' || (call.method === 'POST' && call.path === '/topics'))).toEqual([])
  })

  test('follows a topic renamed at the provider by the id it kept, renames it back, and keeps its words\' new version', async () => {
    await saveIds(t, [{ kind: 'topic', key: 'tips', providerId: 'topic_kept', version: 'words-before' }])
    provider.listed['/topics'] = [
      { id: 'topic_named', ...asProvider(TOPICS.tips) },
      ...others('topic', 30),
      { id: 'topic_kept', ...asProvider({ ...TOPICS.tips, name: 'Tips and tricks' }) },
      { id: 'topic_offers', ...asProvider(TOPICS.offers) },
    ]
    const report = await t.action(syncRef, {})
    expect(report.log).toContainEqual({ action: 'updated', kind: 'topic', key: 'tips', id: 'topic_kept' })
    expect(provider.calls.filter(call => call.method === 'PATCH').map(call => call.path)).toEqual(['/topics/topic_kept'])
    const kept = (await keptIds(t)).find(entry => entry.key === 'tips')!
    expect(kept.providerId).toBe('topic_kept')
    expect(kept.version).not.toBe('words-before')
    // A second sync finds everything as it left it: nothing kept anew, nothing changed.
    provider.calls = []
    provider.listed['/topics']!.find(item => item.id === 'topic_kept')!.name = 'Tips'
    expect(entries(await t.action(syncRef, {}), 'topic')).toEqual(['tips:exists', 'offers:exists'])
    expect(provider.calls.filter(call => call.method !== 'GET')).toEqual([])
  })

  test('takes a key the provider answers 401, or names restricted, for one that may only send; any other refusal fails the sync', async () => {
    provider.answers = []
    refuse(call => call.path === '/topics', 401, 'validation_error', 'API key is invalid')
    expect(await t.action(syncRef, {})).toMatchObject({ key: 'restricted', log: [] })
    provider.answers = []
    refuse(call => call.path === '/topics', 403, 'restricted_api_key', 'This API key is restricted to only send emails')
    expect(await t.action(syncRef, {})).toMatchObject({ key: 'restricted' })
    provider.answers = []
    refuse(call => call.path === '/topics', 500, 'application_error', 'Internal server error')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to list the topics: Internal server error/)
    // A restricted key reached nothing past the topics.
    expect(provider.calls.filter(call => call.path !== '/topics')).toEqual([])
  })

  test('reaches no provider without a key, and reports it missing', async () => {
    vi.stubEnv('EMAIL_API_KEY', '')
    expect(await t.action(syncRef, {})).toMatchObject({ key: 'missing', log: [], topics: 2, postalAddress: true })
    expect(provider.calls).toEqual([])
  })
})

describe('email sync and the accounts\' segment and contact properties', () => {
  test('fails the sync when the provider refuses to list the segments, or the contact properties', async () => {
    refuse(call => call.method === 'GET' && call.path === '/segments')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to list the segments/)
    provider.answers = []
    refuse(call => call.method === 'GET' && call.path === '/contact-properties')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to list the contact properties/)
  })

  test('makes a missing property with its fallback once, says it would on a dry run, and fails on a refusal to make one', async () => {
    expect(entries(await t.action(syncRef, { dryRun: true }), 'property')).toEqual(['plan:would-create', 'strips:would-create'])
    expect(made('/contact-properties')).toEqual([])
    refuse(call => call.method === 'POST' && call.path === '/contact-properties' && call.body?.key === 'strips')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to create the strips contact property/)
    provider.answers = []
    const report = await t.action(syncRef, {})
    expect(entries(report, 'property')).toEqual(['plan:exists', 'strips:created'])
    expect(made('/contact-properties').at(-1)!.body).toEqual({ key: 'strips', type: 'number', fallback_value: 0 })
  })
})

describe('email sync and the provider\'s rate limit', () => {
  /** Run a sync while the test's clock moves, so the waits it makes for the provider pass. */
  async function syncing(app: App): Promise<EmailSyncReport> {
    let done = false
    const running = app.action(syncRef, {})
    const finish = () => {
      done = true
    }
    running.then(finish, finish)
    while (!done) await vi.advanceTimersByTimeAsync(50)
    return running
  }

  /** The time between each call and the one before it. */
  const gaps = () => provider.at.slice(1).map((at, index) => at - provider.at[index]!)

  test('spaces its calls by the limit the provider names', async () => {
    provider.headers = { 'ratelimit-limit': '2', 'ratelimit-remaining': '1', 'ratelimit-reset': '1' }
    expect((await syncing(flowsApp())).key).toBe('full')
    expect(provider.at.length).toBeGreaterThan(5)
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(500)
  })

  test('waits out a window the provider says is spent', async () => {
    provider.headers = { 'ratelimit-limit': '10', 'ratelimit-remaining': '0', 'ratelimit-reset': '3' }
    expect((await syncing(plainApp())).key).toBe('full')
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(3000)
  })

  test('tries a call the provider refuses with its rate limit again, after the wait it names, and the sync goes on', async () => {
    let limited = 0
    provider.answers.push((call) => {
      if (call.method !== 'POST' || call.path !== '/templates' || limited >= 2) return undefined
      limited++
      return { status: 429, body: { name: 'rate_limit_exceeded', message: 'Too many requests. You can only make 10 requests per second.', statusCode: 429 }, headers: { 'retry-after': '2' } }
    })
    const report = await syncing(flowsApp())
    expect(entries(report, 'template')).toEqual(['welcome:created'])
    const templates = provider.calls.flatMap((call, index) => call.method === 'POST' && call.path === '/templates' ? [provider.at[index]!] : [])
    expect(templates).toHaveLength(3)
    expect(templates[1]! - templates[0]!).toBeGreaterThanOrEqual(2000)
    expect(templates[2]! - templates[1]!).toBeGreaterThanOrEqual(2000)
  })

  test('gives up on a call the provider keeps refusing, and says so', async () => {
    provider.answers.push(call => call.method === 'POST' && call.path === '/templates'
      ? { status: 429, body: { name: 'rate_limit_exceeded', message: 'Too many requests.', statusCode: 429 }, headers: { 'retry-after': '1' } }
      : undefined)
    await expect(syncing(flowsApp())).rejects.toThrow(/refused to create the welcome template: Too many requests/)
    expect(made('/templates')).toHaveLength(5)
  })
})

describe('email sync and the lifecycle flows', () => {
  beforeEach(() => {
    vi.stubEnv('EMAIL_FROM', 'Panels <hello@mail.panels.example>')
    provider.listed['/domains'] = [{ id: 'domain_panels', name: 'mail.panels.example', region: 'eu-west-1', status: 'verified' }]
    t = flowsApp()
  })

  test('keeps a template the provider already holds, as it was edited there, and makes only its automation', async () => {
    provider.templates.set('nuxt-backend-welcome', true)
    const report = await t.action(syncRef, {})
    expect(report.log.filter(entry => entry.kind === 'template' || entry.kind === 'automation')).toEqual([
      { action: 'exists', kind: 'template', key: 'welcome', id: 'tpl_nuxt-backend-welcome' },
      { action: 'created', kind: 'automation', key: 'welcome', id: expect.any(String) },
    ])
    expect(made('/templates')).toEqual([])
    expect(JSON.stringify(made('/automations')[0]!.body)).toContain('tpl_nuxt-backend-welcome')
    expect(report.flows.unsynced).toEqual([])
  })

  test.each([
    ['a template it cannot read', (call: Call) => call.method === 'GET' && call.path === '/templates/nuxt-backend-welcome', /refused to read the welcome template/],
    ['a template it cannot publish', (call: Call) => call.path === '/templates/tpl_nuxt-backend-welcome/publish', /refused to publish the welcome template/],
    ['an automation it cannot make', (call: Call) => call.method === 'POST' && call.path === '/automations', /refused to create the welcome automation/],
    ['automations it cannot list', (call: Call) => call.method === 'GET' && call.path === '/automations', /refused to list the automations/],
  ])('fails on %s, and keeps the flow unsynced so nothing starts it', async (_, match, message) => {
    refuse(match, 500, 'application_error')
    await expect(t.action(syncRef, {})).rejects.toThrow(message)
    expect(await flowSettings(t)).toBeNull()
    provider.answers = []
    expect((await t.action(syncRef, { dryRun: true })).flows.unsynced).toEqual(['welcome'])
  })

  test('publishes a template an earlier sync made and could not publish, before it runs the flow', async () => {
    refuse(call => call.path.endsWith('/publish'), 500, 'application_error')
    await expect(t.action(syncRef, {})).rejects.toThrow(/refused to publish the welcome template/)
    provider.answers = []
    expect(entries(await t.action(syncRef, { dryRun: true }), 'template')).toEqual(['welcome:would-update'])
    expect(provider.templates.get('nuxt-backend-welcome')).toBe(false)

    expect(entries(await t.action(syncRef, {}), 'template')).toEqual(['welcome:updated'])
    expect(provider.templates.get('nuxt-backend-welcome')).toBe(true)
    expect(made('/templates')).toHaveLength(1)
    expect(made('/automations')).toHaveLength(1)
    expect(entries(await t.action(syncRef, {}), 'template')).toEqual(['welcome:exists'])
  })

  test('names a flow the deployment still runs that the code no longer declares, and stops it on the sync', async () => {
    await t.action(syncRef, {})
    const kept = (await flowSettings(t))!
    // The deployment runs winBack too, as it did before the app's code dropped it.
    await configureFlows(t, { flows: [...kept.flows, ...lifecycleSettings({ winBack: { topic: 'offers' } }, TOPICS)], caps: kept.caps })
    const dry = await t.action(syncRef, { dryRun: true })
    expect(dry.flows).toEqual({ declared: ['welcome'], unsynced: [], retired: ['winBack'] })
    expect((await t.action(syncRef, {})).flows).toEqual({ declared: ['welcome'], unsynced: [], retired: [] })
    expect((await flowSettings(t))!.flows.map(flow => flow.flow)).toEqual(['welcome'])
  })

  test('writes the flows\' settings once, and leaves them as they are on a sync that finds nothing changed', async () => {
    await t.action(syncRef, {})
    const first = await flowSettings(t)
    expect(first).not.toBeNull()
    vi.setSystemTime(Date.now() + 60_000)
    provider.calls = []
    const again = await t.action(syncRef, {})
    expect(again.log.filter(entry => entry.kind === 'template' || entry.kind === 'automation').map(entry => entry.action)).toEqual(['exists', 'exists'])
    expect(provider.calls.filter(call => call.method !== 'GET')).toEqual([])
    expect((await flowSettings(t))!.syncedAt).toBe(first!.syncedAt)
  })
})
