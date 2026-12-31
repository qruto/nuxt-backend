import { describe, expect, it, vi } from 'vitest'
import { v } from 'convex/values'
import { getFunctionName } from 'convex/server'
import { appTools } from '../../src/convex/agents/tools'
import type { AgentCaller } from '../../src/convex/agents/mcp'
import { keyBuilder as key } from '../../src/convex/keys/endpoints'
import { type ApiEndpoints, describeRoute, readRoutes } from '../../src/convex/keys/routes'

// The endpoints an app offers assistants, as tools: what a model reads of
// each, and what a call of one asks the app's file.

const caller = { kind: 'agent', id: 'c1' } as AgentCaller
const read = (more: object = {}) => key.query({ permission: 'strips:read', summary: 'The newest strips', tool: true, args: {}, returns: v.array(v.string()), handler: () => [], ...more } as never)
const write = (more: object = {}) => key.mutation({ permission: 'strips:write', summary: 'Changes a strip', tool: true, args: {}, returns: v.null(), handler: () => null, ...more } as never)

/** The tools of a list, and what each run asked: the function by name, and the call. */
async function toolsOf(endpoints: ApiEndpoints, answer: unknown = null) {
  const described = readRoutes(endpoints).map(describeRoute)
  const run = vi.fn(async (ref: never, _args: unknown) => getFunctionName(ref) === 'v2:describe' ? described : { json: JSON.stringify(answer), replayed: false })
  const tools = await appTools({ runQuery: run, runMutation: run } as never, 'v2')
  const asked = () => run.mock.calls.slice(1).map(([ref, args]) => [getFunctionName(ref), args])
  return { tools, asked, tool: tools[0]! }
}

describe('an endpoint as a tool', () => {
  it('is one only when it says so', async () => {
    const { tools } = await toolsOf({ 'GET /strips': read(), 'GET /secrets': read({ tool: undefined }), 'POST /strips': write() })
    expect(tools.map(({ name }) => name)).toEqual(['getStrips', 'postStrips'])
  })

  it('says what it does, what it takes and what it answers', async () => {
    const { tool } = await toolsOf({ 'GET /strips/{id}': read({ description: 'With its pages.', args: { id: v.string(), full: v.optional(v.boolean()) }, fields: { full: 'Whether to add the pages.' }, returns: v.object({ title: v.string() }) }) })
    expect(tool).toMatchObject({
      name: 'getStripsById',
      title: 'The newest strips',
      description: 'The newest strips. With its pages.',
      permission: 'strips:read',
      inputSchema: { type: 'object', properties: { id: { type: 'string' }, full: { type: 'boolean', description: 'Whether to add the pages.' } }, required: ['id'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    })
  })

  it('says whether it reads, may do harm, and is safe to ask twice', async () => {
    const { tools } = await toolsOf({
      'GET /strips': read(),
      'POST /strips': write({ tool: { destructive: false } }),
      'POST /strips/{id}/share': write({ args: { id: v.string() }, tool: { openWorld: true } }),
      'PUT /strips/{id}': write({ args: { id: v.string() } }),
      'DELETE /strips/{id}': write({ args: { id: v.string() } }),
    })
    expect(Object.fromEntries(tools.map(({ name, annotations }) => [name, annotations]))).toEqual({
      getStrips: { readOnlyHint: true, openWorldHint: false },
      postStrips: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      postStripsByIdShare: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      putStripsById: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      deleteStripsById: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    })
  })

  it('asks the app\'s file as the connection, its input as text', async () => {
    const reads = await toolsOf({ 'GET /strips': read({ returns: v.object({ title: v.string() }) }) }, { title: 'Moon Cats' })
    expect(await reads.tool.run({ runQuery: async () => ({ json: '{"title":"Moon Cats"}' }) } as never, caller, {})).toEqual({ title: 'Moon Cats' })
    const writes = await toolsOf({ 'POST /strips': write({ args: { title: v.string() } }) })
    const runMutation = vi.fn(async (_ref: never, _args: unknown) => ({ json: 'null' }))
    // A field Convex takes no value for is still the endpoint's to refuse, not a crash.
    expect(await writes.tool.run({ runMutation } as never, caller, { $title: 'x' })).toEqual({ result: null })
    const [ref, args] = runMutation.mock.calls[0]!
    expect([getFunctionName(ref), args]).toEqual(['v2:write', { caller: { kind: 'agent', id: 'c1' }, asks: { route: 'POST /strips', body: '{"$title":"x"}' } }])
  })

  it('puts an answer that is no object in one, and says so', async () => {
    const { tool } = await toolsOf({ 'GET /strips': read() })
    expect(tool.outputSchema).toEqual({ type: 'object', properties: { result: { type: 'array', items: { type: 'string' } } }, required: ['result'], additionalProperties: false })
    expect(await tool.run({ runQuery: async () => ({ json: '["a"]' }) } as never, caller, {})).toEqual({ result: ['a'] })
  })
})

describe('an app without the file', () => {
  const failing = (message: string) => appTools({ runQuery: () => Promise.reject(new Error(message)) } as never, 'v1')

  it('has no tools of its own', async () => {
    expect(await failing('Could not find function for \'v1:describe\'. Did you forget to run `npx convex dev`?')).toEqual([])
  })

  it('is not one whose file crashes', async () => {
    await expect(failing('strips is not defined')).rejects.toThrow('strips is not defined')
  })
})
