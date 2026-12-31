/// <reference types="vite/client" />
import counterTest from '@convex-dev/sharded-counter/test'
import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { asUser, backendTest, drain } from 'nuxt-backend/test'
import { type AgentsApp, call, connected, renew, SITE } from '../helpers/agents'
import schema from '../../templates/panels/backend/schema'

// Panels as someone's AI assistant uses it (templates/panels/backend/v1.ts):
// connected at /mcp, it draws a strip in their workspace, out of its credits,
// and reads the strip once it is drawn.

const functions = import.meta.glob(['../../templates/panels/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts', '!**/*.test.ts'])
const testApp = backendTest(schema, {
  ...functions,
  // convex-test finds the functions' root by its `_generated` directory.
  '../../templates/panels/backend/_generated/api.js': () => Promise.resolve({}),
}, { mounts: { shardedCounter: counterTest } })

const fn = <Kind extends 'query' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as unknown as FunctionReference<Kind>

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('BACKEND_ENVIRONMENT', '')
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', SITE)
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  vi.stubGlobal('fetch', () => Promise.reject(new Error('This suite reaches no network.')))
  for (const level of ['log', 'info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('an assistant draws a strip for its person, and shows it to them', async () => {
  const t = testApp() as unknown as AgentsApp
  const ada = await asUser(t, { email: 'ada@example.com', name: 'Ada' })
  // The free plan has the credits of one strip.
  await t.action(fn<'action'>('backend:startFreePlan'), { entityId: ada.workspaceId })
  const { clientId, tokens } = await connected(t, ada)
  let token = tokens.access_token
  const use = async (name: string, args: Record<string, unknown> = {}) => (await call(t, token, 'tools/call', { name, arguments: args })).body.result

  const { tools } = (await call(t, token, 'tools/list')).body.result as { tools: Array<{ name: string }> }
  expect(tools.map(({ name }) => name)).toEqual(['whoami', 'getStrips', 'postStrips', 'getStripsById', 'postStripsByIdDrawing'])
  expect(await use('postStrips', { idea: ' a' })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('"reason":"idea_length"') }] })

  const drawn = (await use('postStrips', { idea: 'Two cats open a bakery on the moon' })).structuredContent
  expect(drawn).toMatchObject({ idea: 'Two cats open a bakery on the moon', status: 'queued', panels: [] })
  // The credits are held for the first strip, so a second one is refused, and leaves nothing behind.
  expect(await use('postStrips', { idea: 'And a second strip' })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('does not have enough credits') }] })
  await drain(t, vi)
  // Draining runs the clock on past the hour a token works, so the assistant renews it, as it does by itself.
  token = (await renew(t, clientId, tokens.refresh_token)).body.access_token

  const strip = (await use('getStripsById', { id: drawn.id })).structuredContent
  expect(strip).toMatchObject({ status: 'ready' })
  // The stand-in model writes one line, so one panel is drawn.
  expect(strip.panels).toEqual([{ caption: expect.any(String), url: expect.stringMatching(/^https:\/\//) }])
  expect((await use('getStrips')).structuredContent.result.map(({ id }: { id: string }) => id)).toEqual([drawn.id])

  // It is Ada's strip: on her own page, and in her inbox once it was ready.
  const [own] = await ada.query(fn<'query'>('strips:list'), {}) as Array<{ authorId: string, authorEmail: string }>
  expect(own).toMatchObject({ authorId: ada.userId, authorEmail: 'ada@example.com' })
  const inbox = await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 20, cursor: null } }) as { page: Array<{ type: string }> }
  expect(inbox.page.map(({ type }) => type)).toContain('app.strip_ready')
})
