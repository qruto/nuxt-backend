/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import counterTest from '@convex-dev/sharded-counter/test'
import type { StreamId, StreamWriter } from '@convex-dev/persistent-text-streaming'
import { componentsGeneric, type FunctionReference, type GenericActionCtx, type GenericDataModel, makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import { asUser, backendTest, drain as drainScheduled, fixtures, seedWorkspace } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { exportedAccount } from '../helpers/account-export'
import schema from '../../website/backend/schema'

// The playground's writers' room (website/backend/helper.ts, library.ts,
// script.ts, votes.ts), run as the site runs it. Each test holds one
// promise: a plan's notes are counted with the notes themselves and nothing
// public goes round the count; every call that reaches a model asks for a
// passkey on the public demo; a reply and a script cost one credit; a vote
// passes the bot check, a known idea and a limit, and keeps nobody's name;
// and what the room keeps goes with its account or its workspace.

// The first test loads the Agent and RAG components' modules.
vi.setConfig({ testTimeout: 60_000 })

// The streaming component's writer, run to its end before the response goes
// back: the real one runs it behind the response, unawaited.
vi.mock('@convex-dev/persistent-text-streaming', async (importOriginal) => {
  const original = await importOriginal<typeof import('@convex-dev/persistent-text-streaming')>()
  class Awaited extends original.PersistentTextStreaming {
    override async stream<A extends GenericActionCtx<GenericDataModel>>(ctx: A, request: Request, streamId: StreamId, writer: StreamWriter<A>) {
      const appended: string[] = []
      await writer(ctx, request, streamId, async (text) => {
        appended.push(text)
      })
      return new Response(appended.join(''))
    }
  }
  return { ...original, PersistentTextStreaming: Awaited }
})

const testApp = backendTest(schema, import.meta.glob(['../../website/backend/**/*.ts', '../../website/backend/_generated/*.js', '!**/*.d.ts', '!**/convex.config.ts', '!**/auth.config.ts']), { mounts: { shardedCounter: counterTest } })
const { backend } = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

type App = ReturnType<typeof testApp>
type Caller = Awaited<ReturnType<typeof asUser>>
type Page<T> = { page: T[], isDone: boolean, continueCursor: string }
type Votes = Array<{ id: string, idea: string, votes: number }>

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as unknown as FunctionReference<Kind, 'internal'>
const firstPage = { numItems: 20, cursor: null }

let t: App

/**
 * convex-test numbers each component's documents from the same start, so a
 * scheduled reply of the app's can carry the id of a timeout of the Agent
 * component's; cancelling the one then reads as a function that cancels
 * itself, and the reply fails. A deployment's ids are never shared: the
 * app's start further on here.
 */
async function apartFromComponents() {
  await t.run(async (ctx) => {
    for (let count = 0; count < 1_000; count++) await ctx.db.delete(await ctx.db.insert('cannedStrips', { ideaId: 'none', panels: [], ready: false }))
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubEnv('BACKEND_ENVIRONMENT', '')
  vi.stubGlobal('fetch', () => Promise.reject(new Error('This suite reaches no network.')))
  for (const level of ['log', 'info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = testApp()
  await apartFromComponents()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const drain = () => drainScheduled(t, vi)
const refusal = async (call: Promise<unknown>) => getBackendError(await call.then(() => null, (error: unknown) => error))

/** Someone whose workspace is on the free plan: 30 credits, 3 notes. No billing provider is set up. */
async function onFree(options: Parameters<typeof asUser>[1] = {}): Promise<Caller> {
  const caller = await asUser(t, options)
  expect(await t.action(internalFn<'action'>('backend:startFreePlan'), { entityId: caller.workspaceId })).toBe('started')
  return caller
}

const add = (caller: Caller, title = 'Mo', text = 'Mo is a whale who is afraid of deep water.') => caller.mutation(fn<'mutation'>('library:add'), { title, text }) as Promise<string>
const remove = (caller: Caller, documentId: string) => caller.mutation(fn<'mutation'>('library:remove'), { documentId })
const listed = async (caller: Caller) => (await caller.query(fn<'query'>('library:documents'), { paginationOpts: firstPage }) as Page<{ id: string, title: string, status: string }>).page
/** What the page's `useFeatures().quota('notes')` reads. */
const quota = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getFeatures'), {}) as { quotas: Record<string, { limit: number | 'unlimited', used: number }> } | null)?.quotas.notes
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance

describe('the library', () => {
  test('keeps three notes on the free plan, and gives a place back with a note', async () => {
    const ada = await onFree()
    expect(await quota(ada)).toMatchObject({ limit: 3, used: 0 })
    const first = await add(ada)
    await add(ada, 'The harbour')
    await add(ada, 'The keeper')
    expect(await quota(ada)).toMatchObject({ limit: 3, used: 3 })
    expect(await refusal(add(ada, 'One too many'))).toMatchObject({ code: 'quota_exceeded' })
    await drain()
    expect(await listed(ada)).toHaveLength(3)
    // Notes cost no credits.
    expect(await balance(ada)).toBe(30)

    await remove(ada, first)
    expect(await quota(ada)).toMatchObject({ used: 2 })
    // The same note twice, as two clicks at once send it: one place comes back.
    expect(await refusal(remove(ada, first))).toMatchObject({ code: 'forbidden' })
    expect(await quota(ada)).toMatchObject({ used: 2 })
    await add(ada, 'The storm')
    expect(await quota(ada)).toMatchObject({ used: 3 })
  })

  test('two adds at once never pass the limit', async () => {
    const ada = await onFree()
    const outcomes = await Promise.allSettled(['One', 'Two', 'Three', 'Four', 'Five'].map(title => add(ada, title)))
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(3)
    expect(await quota(ada)).toMatchObject({ used: 3 })
    expect(await listed(ada)).toHaveLength(3)
  })

  test('takes no place for a note it refuses', async () => {
    const ada = await onFree()
    for (const text of ['', '   ', 'a'.repeat(5_001)]) {
      expect(await refusal(add(ada, 'Mo', text))).toMatchObject({ code: 'invalid_input', data: { field: 'text', reason: 'note_length' } })
    }
    // The store's own refusal, once the place was taken: the transaction gives it back.
    expect(await refusal(add(ada, ''))).toMatchObject({ code: 'invalid_input' })
    expect(await quota(ada)).toMatchObject({ used: 0 })
    await add(ada, 'Mo', 'a'.repeat(5_000))
  })

  test('has no public way round the quota', async () => {
    const ada = await onFree()
    // What a page can call: the store's own `add`, which knows no quota, is not among it.
    const library = await import('../../website/backend/library') as unknown as Record<string, { isPublic?: boolean }>
    expect(Object.keys(library).filter(name => library[name]!.isPublic).sort()).toEqual(['add', 'documents', 'remove', 'search'])
    // A key would replace a note, and an upload has no length to check: neither is an argument.
    for (const extra of [{ key: 'mo' }, { storageId: 'file' }]) await expect(ada.mutation(fn<'mutation'>('library:add'), { title: 'Mo', text: 'Mo', ...extra })).rejects.toThrow()
    expect(await quota(ada)).toMatchObject({ used: 0 })
  })

  test('is a workspace\'s own: another one neither finds nor removes its notes', async () => {
    const ada = await onFree()
    const grace = await onFree()
    const note = await add(ada)
    await add(grace, 'The baker', 'A robot bakes bread at night.')
    await drain()
    const { passages } = await grace.action(fn<'action'>('library:search'), { query: 'the whale who fears deep water' }) as { passages: Array<{ document: { title: string } }> }
    expect(passages.map(passage => passage.document.title)).not.toContain('Mo')
    expect(await refusal(remove(grace, note))).toMatchObject({ code: 'forbidden' })
    expect(await quota(grace)).toMatchObject({ used: 1 })
    expect((await ada.action(fn<'action'>('library:search'), { query: 'the whale who fears deep water' }) as { passages: Array<{ document: { id: string, title: string } }> }).passages[0]?.document).toEqual({ id: note, title: 'Mo' })
  })
})

describe('the helper and the script', () => {
  test('a reply costs one credit, and reads the workspace\'s notes', async () => {
    const ada = await onFree()
    await add(ada)
    await drain()
    const threadId = await ada.mutation(fn<'mutation'>('helper:send'), { text: 'Plan a strip about Mo the whale' }) as string
    await drain()
    const { page } = await ada.query(fn<'query'>('helper:messages'), { threadId, paginationOpts: firstPage }) as Page<{ role: string, text: string, status: string }>
    expect(page.map(({ role, status }) => ({ role, status }))).toEqual([{ role: 'assistant', status: 'done' }, { role: 'user', status: 'done' }])
    expect(await balance(ada)).toBe(29)
    expect(await ada.query(fn<'query'>('helper:threads'), {})).toHaveLength(1)
    expect(await refusal(ada.mutation(fn<'mutation'>('helper:send'), { text: 'a'.repeat(2_001), threadId }))).toMatchObject({ code: 'invalid_input', data: { field: 'text', reason: 'too_long' } })
    expect(await balance(ada)).toBe(29)
  })

  test('a script is written at the route, for one credit', async () => {
    const ada = await onFree()
    const { streamId } = await ada.action(fn<'action'>('script:start'), { idea: '  A whale learns to knit  ' }) as { streamId: string }
    const response = await t.fetch('/ai/stream', { method: 'POST', body: JSON.stringify({ streamId }) })
    expect(response.status).toBe(200)
    // The mock answers with its prompt: the idea reached the model, trimmed.
    expect(await response.text()).toBe('Test reply to: The idea: A whale learns to knit')
    expect(await balance(ada)).toBe(29)
    for (const idea of ['  ', 'a'.repeat(201)]) expect(await refusal(ada.action(fn<'action'>('script:start'), { idea }))).toMatchObject({ code: 'invalid_input', data: { field: 'idea', reason: 'idea_length' } })
    expect(await balance(ada)).toBe(29)
  })

  test('neither takes what the moderation refuses, nor a credit for it', async () => {
    const ada = await onFree()
    expect(await refusal(ada.action(fn<'action'>('script:start'), { idea: `A fox ${fixtures.unsafe('S1')}` }))).toMatchObject({ code: 'invalid_input', data: { reason: 'content_blocked' } })
    await ada.mutation(fn<'mutation'>('helper:send'), { text: `A fox ${fixtures.unsafe('S1')}` })
    await drain()
    expect(await balance(ada)).toBe(30)
  })
})

describe('on the public demo', () => {
  test('every call that reaches a model takes a passkey sign-in', async () => {
    const ada = await onFree({ signInMethod: 'email-otp' })
    const note = await add(ada)
    await drain()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const calls: Array<(caller: Caller) => Promise<unknown>> = [
      caller => caller.mutation(fn<'mutation'>('helper:send'), { text: 'Plan a strip' }),
      caller => caller.action(fn<'action'>('script:start'), { idea: 'A whale learns to knit' }),
      caller => add(caller, 'The harbour'),
      caller => caller.action(fn<'action'>('library:search'), { query: 'whale' }),
    ]
    for (const call of calls) expect(await refusal(call(ada))).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_required' } })
    expect(await balance(ada)).toBe(30)
    // Reading and removing reach no model, and stay open.
    expect(await listed(ada)).toHaveLength(1)
    await remove(ada, note)

    const grace = await onFree({ signInMethod: 'passkey' })
    for (const call of calls) await call(grace)
    await drain()
  })
})

describe('the vote', () => {
  const votes = () => t.query(fn<'query'>('votes:list'), {}) as Promise<Votes>
  const cast = (ideaId: string, human?: string | null) => t.action(fn<'action'>('votes:cast'), { ideaId, ...(human === undefined ? {} : { human }) })

  test('counts for someone signed out, for ideas the demo has not drawn', async () => {
    const { CANNED_IDEAS } = await import('../../website/backend/demo')
    const before = await votes()
    expect(before.map(({ votes }) => votes)).toEqual([0, 0, 0, 0])
    expect(before.filter(({ id, idea }) => CANNED_IDEAS.some(canned => canned.id === id || canned.idea === idea))).toEqual([])
    await cast(before[1]!.id)
    await cast(before[1]!.id, null)
    expect((await votes()).map(({ votes }) => votes)).toEqual([0, 2, 0, 0])
  })

  test('refuses an idea nobody can vote for', async () => {
    expect(await refusal(cast('surfing-cat'))).toMatchObject({ code: 'invalid_input', data: { field: 'ideaId', reason: 'unknown_idea' } })
  })

  test('refuses a vote without a proof, or with a bad one, where bots are checked', async () => {
    vi.stubEnv('PROTECTION_PROOF_SECRET', 'a-proof-secret-of-the-writers-room-suite-0123456789')
    for (const human of [undefined, null, 'not-a-proof']) expect(await refusal(cast('fast-snail', human))).toMatchObject({ code: 'forbidden', data: { reason: 'bot_check' } })
    expect((await votes()).every(({ votes }) => votes === 0)).toBe(true)
  })

  test('takes sixty a minute for an idea, and still takes them for another', async () => {
    for (let count = 0; count < 60; count++) await cast('fast-snail')
    expect(await refusal(cast('fast-snail'))).toMatchObject({ code: 'rate_limited' })
    await cast('lonely-cactus')
    expect((await votes()).map(({ id, votes }) => [id, votes])).toEqual([['late-postman', 0], ['fast-snail', 60], ['library-ghost', 0], ['lonely-cactus', 1]])
  })
})

describe('what the room keeps', () => {
  test('is in its account\'s export, and goes with the account and its workspace', async () => {
    const ada = await onFree()
    await add(ada)
    await ada.mutation(fn<'mutation'>('helper:send'), { text: 'Plan a strip' })
    await drain()
    const data = await exportedAccount(t, backend, ada.userId)
    expect(data).toMatchObject({ knowledge: [expect.objectContaining({ title: 'Mo' })] })
    expect(JSON.stringify(data)).toContain('Plan a strip')

    await t.mutation(backend.account.forget as unknown as FunctionReference<'mutation'>, { userId: ada.userId })
    await drain()
    expect(await exportedAccount(t, backend, ada.userId)).toBeNull()
    const left = await t.query(backend.ai.listDocuments as unknown as FunctionReference<'query'>, { store: 'openai/text-embedding-3-small@1536', owner: ada.workspaceId, paginationOpts: firstPage }) as Page<unknown>
    expect(left.page).toEqual([])
  })

  test('goes with a deleted workspace, for everyone in it, and no other', async () => {
    const workspace = await seedWorkspace(t)
    const owner = await onFree({ workspace, workspaceRole: 'owner' })
    const member = await asUser(t, { workspace })
    const other = await onFree()
    for (const caller of [owner, member, other]) await add(caller)
    await member.mutation(fn<'mutation'>('helper:send'), { text: 'Plan a strip' })
    await drain()
    expect(await listed(owner)).toHaveLength(2)
    expect(await member.query(fn<'query'>('helper:threads'), {})).toHaveLength(1)
    // What `/organization/delete` starts once the workspace is gone.
    await t.mutation(backend.account.forget as unknown as FunctionReference<'mutation'>, { workspaceId: owner.workspaceId })
    await drain()
    expect(await listed(owner)).toEqual([])
    expect(await member.query(fn<'query'>('helper:threads'), {})).toEqual([])
    expect(await listed(other)).toHaveLength(1)
  })

  test('a note added to a workspace that stays keeps its place in the count', async () => {
    const workspace = await seedWorkspace(t)
    const owner = await onFree({ workspace, workspaceRole: 'owner' })
    const member = await asUser(t, { workspace })
    const note = await add(member)
    await drain()
    await t.mutation(backend.account.forget as unknown as FunctionReference<'mutation'>, { userId: member.userId })
    await drain()
    expect(await listed(owner)).toHaveLength(1)
    expect(await quota(owner)).toMatchObject({ used: 1 })
    await remove(owner, note)
    expect(await quota(owner)).toMatchObject({ used: 0 })
  })
})

test('http.ts loads the script, which the route would not know otherwise', () => {
  expect(readFileSync('website/backend/http.ts', 'utf8')).toContain('import \'./script\'')
})
