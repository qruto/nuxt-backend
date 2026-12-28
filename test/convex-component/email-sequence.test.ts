/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest, type TestConvex } from 'convex-test'
import { componentsGeneric, defineSchema, defineTable, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import workflowComponent from '@convex-dev/workflow/test'
import component, { backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { setupEmail } from '#hub/email'
import { defineEmailSequence, setupWorkflows } from '#hub/workflows'

// `defineEmailSequence` with a `userId`, run end to end on a sequence shaped
// like the scaffold's onboarding drip: it reads the account through the real
// auth adapter before each email, so a deleted account gets nothing and a
// changed address gets the email at the new one. The scaffold's own drip is
// held to that shape in test/unit/scaffold-parity.test.ts. The transport is an app mutation that records what it was
// handed, so the test sees exactly what the sequence sent.

const DAY = 86_400_000
const schema = defineSchema({ sent: defineTable({ to: v.string(), subject: v.string() }) })
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const workflow = setupWorkflows(componentsGeneric() as never)
const onSignup = defineEmailSequence(workflow, {
  backend: {
    email: { send: makeFunctionReference<'mutation'>('workflows:record') },
    adapter: { findOne: components.backend.adapter.findOne },
  },
}, {
  args: { userId: v.string(), email: v.string(), name: v.string() },
  steps: [{
    after: 3 * DAY,
    email: ({ email, name }) => ({ to: email, subject: `How is it going, ${name}?`, text: 'Reply if anything is in your way.' }),
  }],
})
const record = mutationGeneric({
  args: { to: v.string(), subject: v.string(), text: v.optional(v.string()) },
  handler: async (ctx, { to, subject }) => {
    await ctx.db.insert('sent', { to, subject })
    return null
  },
})
const begin = mutationGeneric({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    await workflow.start(ctx, makeFunctionReference<'mutation'>('workflows:onSignup') as never, args as never)
  },
})
const listSent = queryGeneric({ args: {}, handler: async ctx => await ctx.db.query('sent').collect() })

let t: TestConvex<typeof schema>

beforeEach(() => {
  vi.useFakeTimers()
  t = convexTest(schema, {
    './_generated/api.js': () => Promise.resolve({}),
    './workflows.js': () => Promise.resolve({ onSignup, record, begin, listSent }),
  })
  component.register(t)
  workflowComponent.register(t)
})

afterEach(() => {
  vi.useRealTimers()
})

async function signUp(email: string, name: string): Promise<string> {
  const user = await t.mutation(components.backend.adapter.create, {
    input: { model: 'user', data: { name, email, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
  } as never) as { _id: string }
  await t.mutation(makeFunctionReference<'mutation'>('workflows:begin'), { userId: user._id, email, name })
  return user._id
}

const sent = () => t.query(makeFunctionReference<'query'>('workflows:listSent'), {}) as Promise<Array<{ to: string, subject: string }>>

// Each test drives the real workflow engine through every scheduled step, so
// its time depends on load: under the full parallel run (and on Windows CI)
// it passed the 5 s default. The work is bounded; the timeout says so.
describe('defineEmailSequence with a userId', { timeout: 20_000 }, () => {
  test('sends to the account as it is when the step is due', async () => {
    const userId = await signUp('ada@example.com', 'Ada')
    await t.mutation(components.backend.adapter.updateOne, {
      input: { model: 'user', where: [{ field: '_id', value: userId }], update: { email: 'ada@new.example', name: 'Ada L.' } },
    } as never)

    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await sent()).toEqual([expect.objectContaining({ to: 'ada@new.example', subject: 'How is it going, Ada L.?' })])
  })

  test('ends without an email when the account was deleted in the meantime', async () => {
    const userId = await signUp('bob@example.com', 'Bob')
    await t.mutation(components.backend.adapter.deleteOne, {
      input: { model: 'user', where: [{ field: '_id', value: userId }] },
    } as never)

    await t.finishAllScheduledFunctions(vi.runAllTimers)

    expect(await sent()).toEqual([])
  })

  test('sends as started when the account is unchanged', async () => {
    await signUp('cy@example.com', 'Cy')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await sent()).toEqual([expect.objectContaining({ to: 'cy@example.com', subject: 'How is it going, Cy?' })])
  })
})

// A step's `topic` over the app's own email domain: the choice, the sending
// rules and the way out are `email.send`'s, whichever function sends.
describe('a sequence with an email under a topic', { timeout: 20_000 }, () => {
  const email = setupEmail(components as never, { brand: { address: '1 Panel Street, Lyon' }, topics: { tips: { name: 'Tips', description: 'How to draw better strips.', subscribedByDefault: true } } })
  const sequence = (topic: string) => defineEmailSequence(workflow, components as never, {
    args: { email: v.string() },
    steps: [
      { after: DAY, email: ({ email }) => ({ to: email, subject: 'A tip', html: '<p>Ink last.</p>', topic }) },
      { after: DAY, email: ({ email }) => ({ to: email, subject: 'Your strip', text: 'It is ready.' }) },
    ],
    email,
  })
  // A sequence whose first email gets its topic while people are in it.
  let marked = false
  const later = defineEmailSequence(workflow, components as never, {
    args: { email: v.string() },
    steps: [
      { after: 0, email: ({ email }) => ({ to: email, subject: 'A tip', text: 'Ink last.', ...(marked ? { topic: 'tips' } : {}) }) },
      { after: DAY, email: ({ email }) => ({ to: email, subject: 'Another', text: 'Letter first.', topic: 'tips' }) },
    ],
    email,
  })
  const start = mutationGeneric({
    args: { name: v.string(), email: v.string() },
    handler: async (ctx, args) => workflow.start(ctx, makeFunctionReference<'mutation'>(`test:${args.name}`) as never, { email: args.email } as never),
  })
  const leave = mutationGeneric({
    args: { email: v.string() },
    handler: async (ctx, args) => ctx.runMutation(components.backend.preferences.choose, { email: args.email, topic: { key: 'tips', subscribedByDefault: true, doubleOptIn: false }, subscribe: false, source: 'profile' }),
  })
  const status = queryGeneric({ args: { id: v.string() }, handler: async (ctx, { id }) => (await workflow.status(ctx, id as never)).type })
  const testApp = backendTest(defineSchema({}), {
    './_generated/api.js': () => Promise.resolve({}),
    './email.js': () => Promise.resolve({ ...email.api }),
    './test.js': () => Promise.resolve({ tips: sequence('tips'), gossip: sequence('gossip'), later, start, leave, status }),
  })
  let app: ReturnType<typeof testApp>
  let mail: Array<{ to: string[], subject: string, html?: string, headers?: Record<string, string> }>

  beforeEach(() => {
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
    vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
    vi.stubEnv('SITE_URL', 'https://panels.example')
    vi.stubEnv('CONVEX_SITE_URL', 'https://panels.convex.site')
    vi.spyOn(console, 'info').mockImplementation(() => {})
    mail = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const batch = new URL(String(input instanceof Request ? input.url : input)).pathname === '/emails/batch' ? JSON.parse(String(init?.body)) as typeof mail : []
      mail.push(...batch)
      return Response.json({ data: batch.map((_, index) => ({ id: `email_${mail.length + index}` })) })
    }))
    app = testApp()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** Run a sequence to its end: how it ended. */
  async function run(name: string, to: string): Promise<string> {
    const id = await app.mutation(makeFunctionReference<'mutation'>('test:start'), { name, email: to })
    await app.finishAllScheduledFunctions(vi.runAllTimers)
    return app.query(makeFunctionReference<'query'>('test:status'), { id })
  }

  test('sends it to someone in the topic, with its way out, and the next one as transactional', async () => {
    expect(await run('tips', 'delivered+in@resend.dev')).toBe('completed')
    expect(mail.map(({ to, subject }) => [[to].flat().join(), subject])).toEqual([['delivered+in@resend.dev', 'A tip'], ['delivered+in@resend.dev', 'Your strip']])
    const [tip, strip] = mail
    expect(JSON.stringify(tip!.headers)).toContain('List-Unsubscribe')
    expect(tip!.html).toContain('1 Panel Street, Lyon')
    expect(JSON.stringify(strip!.headers ?? {})).not.toContain('List-Unsubscribe')
  })

  test('leaves it out for someone who left the topic, and goes on', async () => {
    await app.mutation(makeFunctionReference<'mutation'>('test:leave'), { email: 'delivered+out@resend.dev' })
    expect(await run('tips', 'delivered+out@resend.dev')).toBe('completed')
    expect(mail.map(({ subject }) => subject)).toEqual(['Your strip'])
  })

  test('lets a step gain its topic while someone is in the sequence', async () => {
    marked = false
    const id = await app.mutation(makeFunctionReference<'mutation'>('test:start'), { name: 'later', email: 'delivered+in@resend.dev' })
    for (let turn = 0; turn < 40 && mail.length === 0; turn++) {
      vi.advanceTimersByTime(1000)
      await app.finishInProgressScheduledFunctions()
    }
    expect(mail.map(({ subject }) => subject)).toEqual(['A tip'])
    marked = true
    await app.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await app.query(makeFunctionReference<'query'>('test:status'), { id })).toBe('completed')
    expect(mail.map(({ subject }) => subject)).toEqual(['A tip', 'Another'])
  })

  test('fails on a topic nobody declared, rather than send it as transactional', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run('gossip', 'delivered+in@resend.dev')).toBe('failed')
    expect(mail).toEqual([])
  })
})
