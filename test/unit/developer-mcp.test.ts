import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMissingMcpSdk, mcpStartRefusal } from '../../src/cli/mcp'
import { docsClient, releaseLine, type DocsClient } from '../../src/mcp/docs'
import { createDeveloperMcpServer, developerMcpInstructions } from '../../src/mcp/server'

// The developer MCP server as one list of tools: what it lists in each
// mode, how it annotates them, how it answers a refusal, and the docs tool,
// over a real MCP client. The reads are in developer-mcp-project.test.ts,
// the writes in developer-mcp-writes.test.ts.

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'developer-mcp-'))
  for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_SELF_HOSTED_URL']) vi.stubEnv(name, undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const docs: DocsClient = {
  call: async (name, args) => ({ content: [{ type: 'text', text: `${name} ${JSON.stringify(args)}` }] }),
  line: async () => '0.2.x',
}

async function connect({ prod = false } = {}) {
  const { server, close } = createDeveloperMcpServer({ rootDir: dir, prod, docs })
  const client = new Client({ name: 'test', version: '0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>, isError?: boolean }
    return { text: result.content.map(item => item.text).join('\n'), isError: result.isError === true }
  }
  const closeBoth = async () => {
    await client.close()
    await close()
  }
  return { client, call, close: closeBoth }
}

describe('the developer MCP server', () => {
  it('lists a few tools over the engine and the commands: six that read, three that write', async () => {
    const { client, close } = await connect()
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).toEqual(['doctor', 'capabilities', 'upgrade_plan', 'billing_check', 'inbox', 'docs', 'fix', 'upgrade', 'env_push'])
    const annotations = Object.fromEntries(tools.map(tool => [tool.name, tool.annotations]))
    for (const name of ['doctor', 'capabilities', 'upgrade_plan', 'billing_check', 'inbox', 'docs']) expect(annotations[name], name).toMatchObject({ readOnlyHint: true, destructiveHint: false })
    for (const name of ['fix', 'upgrade', 'env_push']) expect(annotations[name], name).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(annotations.billing_check).toMatchObject({ openWorldHint: true })
    // Every write takes dry_run, true by default, and confirm, false by default.
    for (const name of ['fix', 'upgrade', 'env_push']) {
      expect(tools.find(tool => tool.name === name)!.inputSchema.properties, name).toMatchObject({ dry_run: { type: 'boolean', default: true }, confirm: { type: 'boolean', default: false } })
    }
    await close()
  })

  it('with --prod, lists the reads alone, and tells the agent so', async () => {
    const { client, close } = await connect({ prod: true })
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['doctor', 'capabilities', 'upgrade_plan', 'billing_check', 'inbox', 'docs'])
    expect(client.getInstructions()).toBe(developerMcpInstructions(true))
    expect(developerMcpInstructions(true)).not.toContain('env_push')
    expect(developerMcpInstructions(false)).toContain('dry_run: false and confirm: true')
    await close()
  })

  it('answers a refusal as an error the agent can act on, not a crash', async () => {
    const { call, close } = await connect()
    expect(await call('nope')).toMatchObject({ isError: true, text: 'No tool named nope.' })
    expect(await call('status')).toMatchObject({ isError: true, text: 'No tool named status.' })
    expect(await call('docs')).toMatchObject({ isError: true, text: expect.stringContaining('Pass query to search the docs, or path to read a page') })
    await close()
  })

  it('answers the docs from the docs MCP, a search or a page, saying so when they describe another release line', async () => {
    const installed = join(dir, 'node_modules/nuxt-backend')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ version: '0.2.3' }))
    const { call, close } = await connect()
    expect(await call('docs', { path: '/docs/build/billing/catalog' })).toEqual({ isError: false, text: 'get-page {"path":"/docs/build/billing/catalog"}' })
    expect((await call('docs', { query: 'credits' })).text).toBe('search {"query":"credits","limit":8}')
    expect(await call('docs', { query: 'credits', path: '/docs' })).toMatchObject({ isError: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ version: '0.1.0' }))
    expect((await call('docs', { path: '/docs' })).text).toContain('These docs describe nuxt-backend 0.2.x, and this project installed 0.1.0.')
    await close()
  })
})

describe('the docs client', () => {
  it('posts one JSON-RPC message per call, and notes another release line', async () => {
    const bodies: Array<{ method: string }> = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { method: string }
      bodies.push(body)
      const result = body.method === 'initialize' ? { serverInfo: { version: '0.3.x' } } : { content: [{ type: 'text', text: 'page' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 })
    }) as typeof fetch
    const client = docsClient('https://docs.example/mcp', fetchImpl)
    expect(await client.line()).toBe('0.3.x')
    expect(await client.call('get-page', { path: '/docs' })).toEqual({ content: [{ type: 'text', text: 'page' }] })
    expect(bodies.map(body => body.method)).toEqual(['initialize', 'tools/call'])
    expect(releaseLine('0.2.4')).toBe('0.2.x')
  })
})

describe('nuxt-backend mcp', () => {
  it('refuses --prod with a deploy key for another deployment', () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:happy-cat-123|secret')
    expect(mcpStartRefusal(dir, true)).toMatch(/--prod refused: CONVEX_DEPLOY_KEY is a dev deployment key/)
    expect(mcpStartRefusal(dir, false)).toBeNull()
    expect(mcpStartRefusal(join(dir, 'missing'), false)).toMatch(/does not exist/)
  })

  it('tells a missing SDK apart from a failure inside the server', () => {
    // The SDK is an optional peer: an app that never ran `init` may not have it.
    const missing = Object.assign(new Error('Cannot find package \'@modelcontextprotocol/sdk\' imported from /app/node_modules/nuxt-backend/dist/mcp.mjs'), { code: 'ERR_MODULE_NOT_FOUND' })
    expect(isMissingMcpSdk(missing)).toBe(true)
    expect(isMissingMcpSdk(Object.assign(new Error('Cannot find package \'zod\''), { code: 'ERR_MODULE_NOT_FOUND' }))).toBe(false)
    expect(isMissingMcpSdk(new Error('@modelcontextprotocol/sdk failed to connect'))).toBe(false)
  })
})
