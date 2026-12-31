/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import counterTest from '@convex-dev/sharded-counter/test'
import { componentsGeneric, makeFunctionReference } from 'convex/server'
import { backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { PEOPLE } from '../../templates/panels/backend/samplePeople'
import schema from '../../templates/panels/backend/schema'

// Panels' sample data (templates/panels/backend/sample.ts), as `npm run
// sample` loads it. Its functions write accounts and strips outside every
// sign-in check, and Panels gets deployed: each one must refuse every
// deployment but one on the developer's own machine. There, one run gives
// the app what the guide promises, and a second run adds nothing.

// A local deployment has no account, and the Convex AI Gateway gives it no
// token. convex-test gives one, and a call would then go out to the real
// gateway: refused here as it is there, with no request leaving the suite
// either way (`fetch`, below).
vi.mock('convex/server', async importOriginal => ({
  ...await importOriginal<typeof import('convex/server')>(),
  getServiceToken: () => Promise.reject(new Error('`getServiceToken("ai-gateway")` requires an authenticated local deployment.')),
}))
const network = vi.fn(() => Promise.reject(new Error('This suite reaches no network.')))

const testApp = backendTest(schema, {
  ...import.meta.glob(['../../templates/panels/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts', '!**/*.test.ts']),
  // convex-test finds the functions' root by its `_generated` directory.
  '../../templates/panels/backend/_generated/api.js': () => Promise.resolve({}),
}, { mounts: { shardedCounter: counterTest } })
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

type Account = { key: string, userId: string, workspaceId: string }

const load = makeFunctionReference<'action', Record<string, never>, { name: string, signInAs: string, see: string, buy?: string }[]>('sample:load')
const addPeople = makeFunctionReference<'mutation', Record<string, never>, Account[]>('sample:addPeople')
const addStrips = makeFunctionReference<'mutation', { accounts: Account[] }, null>('sample:addStrips')
const claimNote = makeFunctionReference<'mutation', { workspaceId: string, title: string }, boolean>('sample:claimNote')

let t: ReturnType<typeof testApp>

// The first test loads the Agent and RAG components' modules.
vi.setConfig({ testTimeout: 60_000 })

beforeEach(() => {
  // A strip notifies its author, whose email goes out from a scheduled
  // function: the clock is ours so each test runs that work out before it ends.
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  vi.stubEnv('SITE_URL', 'http://localhost:3000')
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
  vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
  network.mockClear()
  vi.stubGlobal('fetch', network)
  t = testApp()
})

afterEach(async () => {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const users = async () => (await t.query(components.backend.adapter.findMany, { model: 'user', paginationOpts: { numItems: 50, cursor: null } } as never) as { page: { _id: string, email: string, role?: string, passkeyOnly?: boolean }[] }).page
const notesOf = async (owner: string) => (await t.query(components.backend.ai.listDocuments, { store: 'openai/text-embedding-3-small@1536', owner, paginationOpts: { numItems: 10, cursor: null } })).page

describe('Panels\' sample data', () => {
  test.each([
    ['a cloud deployment', { CONVEX_CLOUD_URL: 'https://happy-otter-123.convex.cloud' }],
    ['a self-hosted production, on a loopback address', { BACKEND_ENVIRONMENT: 'production' }],
    ['a sandbox', { BACKEND_ENVIRONMENT: 'sandbox' }],
    ['a deployment that names no environment', { BACKEND_ENVIRONMENT: '' }],
  ])('refuses %s, writing nothing', async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    await expect(t.action(load, {})).rejects.toThrow(/your own machine only/)
    await expect(t.mutation(addPeople, {})).rejects.toThrow(/your own machine only/)
    await expect(t.mutation(addStrips, { accounts: [{ key: 'owner', userId: 'user_1', workspaceId: 'ws_1' }] })).rejects.toThrow(/your own machine only/)
    await expect(t.mutation(claimNote, { workspaceId: 'ws_1', title: 'Mo' })).rejects.toThrow(/your own machine only/)
    expect(await users()).toEqual([])
    expect(await t.run(ctx => ctx.db.query('strips').take(1))).toEqual([])
  })

  test('says who to sign in as, and makes every one of them', async () => {
    const listed = await t.action(load, {})
    expect(listed.map(({ signInAs }) => signInAs)).toEqual(PEOPLE.map(({ email }) => email))
    const made = new Map((await users()).map(user => [user.email, user]))
    expect([...made.keys()].sort()).toEqual(PEOPLE.map(({ email }) => email).sort())
    // An address a test inbox of the email provider's: no mail reaches a person.
    for (const { email } of PEOPLE) expect(email).toMatch(/^delivered\+[a-z]+@resend\.dev$/)
    expect(made.get('delivered+passkeyadmin@resend.dev')).toMatchObject({ role: 'admin', passkeyOnly: true })
    expect(network).not.toHaveBeenCalled()
  })

  test('gives the app a team, a drawn strip with its news, a waiting one, a reported one, notes and credits, once', async () => {
    await t.action(load, {})
    const accounts = new Map((await t.mutation(addPeople, {})).map(account => [account.key, account]))
    const [owner, member, free] = ['owner', 'member', 'free'].map(key => accounts.get(key)!) as [Account, Account, Account]
    const state = async () => ({
      users: (await users()).length,
      strips: await t.run(ctx => ctx.db.query('strips').take(50)),
      notes: (await notesOf(owner.workspaceId)).map(({ title, status }) => [title, status]).sort(),
      inbox: (await t.query(components.backend.notifications.list, { userId: owner.userId, paginationOpts: { numItems: 5, cursor: null } })).page.map(({ type, link }) => [type, link]),
      reports: (await t.query(components.backend.reports.reportsConsole, {})).subjects.map(({ table, id, open }) => [table, id, open]),
      trail: (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: owner.workspaceId, viewerId: owner.userId }, paginationOpts: { numItems: 10, cursor: null } })).page.map(entry => entry.type),
    })
    const first = await state()

    // The member opens in the owner's workspace; everyone else in one of their own.
    expect(member.workspaceId).toBe(owner.workspaceId)
    expect(new Set([...accounts.values()].map(({ workspaceId }) => workspaceId)).size).toBe(PEOPLE.length - 1)
    // Acme's trail reads as the real flows would have left it.
    expect(first.trail).toEqual(expect.arrayContaining(['workspace.invitation_accepted', 'workspace.member_invited', 'workspace.created']))

    const drawn = first.strips.find(({ authorId }) => authorId === owner.userId)!
    expect(drawn).toMatchObject({ status: 'ready', panels: [{ caption: 'The pigeons hang a sign: open.' }, {}, {}] })
    expect(first.strips.find(({ authorId }) => authorId === member.userId)).toMatchObject({ status: 'queued', workspaceId: owner.workspaceId })
    // The panels are the workspace's files: its members read them, nobody else does.
    for (const { imageId } of drawn.panels) {
      expect(await t.query(components.backend.storage.url, { storageId: imageId, userId: member.userId })).toEqual(expect.any(String))
      expect(await t.query(components.backend.storage.url, { storageId: imageId, userId: free.userId })).toBeNull()
    }
    expect(first.inbox).toContainEqual(['app.strip_ready', `/strips/${drawn._id}`])
    expect(first.reports).toEqual([['strips', first.strips.find(({ authorId }) => authorId === free.userId)!._id, 1]])
    expect(first.notes).toEqual([['Pip and Coo', 'ready'], ['The windowsill café', 'ready']])
    // Two of the free plan's three notes are taken, and one more fits.
    const claim = (title: string) => t.mutation(claimNote, { workspaceId: owner.workspaceId, title })
    expect(await t.query(components.backend.funnel.source, { userId: free.userId })).toMatchObject({ asked: true, answer: 'podcast' })

    await t.action(load, {})
    expect(await state()).toEqual(first)
    expect([await claim('Pip and Coo'), await claim('Third'), await claim('Fourth')]).toEqual([false, true, false])
    expect(network).not.toHaveBeenCalled()
  })
})
